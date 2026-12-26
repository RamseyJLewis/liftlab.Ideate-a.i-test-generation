import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryLedger } from '../server/ai/budget.ts';
import { createGateway } from '../server/ai/gateway.ts';
import { createMockProvider } from '../server/ai/mock-providers.ts';
import { createMemoryQuota } from '../server/ai/quota.ts';
import { openOperatorLimits, openSqliteLimits } from '../server/ai/sqlite-limits.ts';

const at = Date.UTC(2026, 11, 23, 12), day = 86_400_000;
const budget = { principalDailyMicros: 10, dailyMicros: 15, monthlyMicros: 25 }, quota = { userLimit: 2, globalLimit: 3, principalLimit: 2 };
const temp = await mkdtemp(join(tmpdir(), 'lift-limits-'));
const opened = [];
let files = 0;
const newPath = () => join(temp, 'limits-' + (++files) + '.db');
const open = (config = {}) => { const store = openSqliteLimits({ path: newPath(), budget, quota, ...config }); opened.push(store); return store; };
test.after(async () => { for (const s of opened) try { s.close(); } catch { /* closed by its test */ } await rm(temp, { recursive: true, force: true }); });

// Any future shared store should pass these same two tests.
const kinds = {
  memory: { ledger: () => createMemoryLedger(budget), quota: () => createMemoryQuota(quota) },
  sqlite: { ledger: () => open().ledger, quota: () => open().quota }
};
for (const [kind, make] of Object.entries(kinds)) {
  test(kind + ' ledger: every limit, settlement, UTC rollover and a clock that moves back', async () => {
    const ledger = make.ledger(), take = (principal, micros, when) => ledger.reserve({ principal, micros, at: when });
    assert.ok(await take('a', 10, at));
    assert.equal(await take('a', 1, at), null);
    assert.ok(await take('b', 5, at));
    assert.equal(await take('c', 1, at), null);
    const id = await take('a', 10, at + day);
    assert.equal(await take('b', 1, at + day), null);
    await ledger.settle(id, 2);
    await ledger.settle(id, 2);
    await assert.rejects(ledger.settle(id, 0), /RESERVATION_SETTLED/);
    await assert.rejects(ledger.settle('unknown', 0), /RESERVATION_UNKNOWN/);
    // The clock moved back one day. That day has budget left, but it is closed.
    assert.equal(await take('c', 0, at), null);
    assert.deepEqual(ledger.totals(at + day), { day: 2, month: 17 });
    const january = Date.UTC(2027, 0, 1);
    const next = await take('a', 10, january);
    assert.ok(next && next !== id);
    await assert.rejects(ledger.settle(id, 9), /RESERVATION_SETTLED/);
    assert.equal(ledger.totals(january).month, 10);
    assert.equal(ledger.totals(at).month, 17);
    assert.equal(await take('b', 1, at), null);
    await assert.rejects(take('a', 1, Number.NaN));
    await assert.rejects(take('a', -1, january));
    await assert.rejects(ledger.settle(next, 0.5));
  });

  test(kind + ' ledger: a cost that arrives after the month ends is counted in its own month', async () => {
    const ledger = make.ledger(), december = Date.UTC(2026, 11, 31, 23, 59, 59), january = Date.UTC(2027, 0, 1);
    const late = await ledger.reserve({ principal: 'a', micros: 10, at: december });
    await ledger.reserve({ principal: 'a', micros: 10, at: january });
    assert.deepEqual([ledger.totals(december), ledger.totals(january)], [{ day: 10, month: 10 }, { day: 10, month: 10 }]);
    await ledger.settle(late, 20);
    assert.deepEqual([ledger.totals(december), ledger.totals(january)], [{ day: 20, month: 20 }, { day: 10, month: 10 }]);
  });

  test(kind + ' ledger: keeps the 13 newest months with spending, so one clock jump cannot erase the record', async () => {
    const ledger = make.ledger(), month = n => Date.UTC(2026, n, 1);
    const ids = [];
    for (let n = 0; n < 13; n++) ids.push(await ledger.reserve({ principal: 'a', micros: 5, at: month(n) }));
    assert.equal(ledger.totals(month(0)).month, 5);
    assert.ok(await ledger.reserve({ principal: 'a', micros: 5, at: Date.UTC(2090, 0, 1) }));
    assert.equal(ledger.totals(month(0)).month, 0);
    for (let n = 1; n < 13; n++) assert.equal(ledger.totals(month(n)).month, 5);
    await assert.rejects(ledger.settle(ids[0], 1), /RESERVATION_UNKNOWN/);
    await ledger.settle(ids[1], 1);
  });

  test(kind + ' quota: no 60-second span exceeds a limit', async () => {
    const store = make.quota();
    for (const [principal, when, expected] of [['a', 59_000, true], ['a', 59_500, true], ['a', 61_000, false], ['b', 61_000, true], ['b', 61_000, false], ['c', 119_100, false], ['a', 119_100, true], ['a', 0, false]]) {
      assert.equal(await store.take(principal, when), expected, principal + ' at ' + when);
    }
    await assert.rejects(store.take('a', Number.NaN));
  });
}

const script = (path, body) =>
  `import { openOperatorLimits, openSqliteLimits } from ${JSON.stringify(new URL('../server/ai/sqlite-limits.ts', import.meta.url).href)};
   const store = openSqliteLimits({ path: ${JSON.stringify(path)}, budget: { principalDailyMicros: 1000, dailyMicros: 20, monthlyMicros: 1000 }, quota: { userLimit: 100, globalLimit: 12, principalLimit: 100 } });
   ${body}`;
const child = (path, body) => spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', script(path, body)], { stdio: ['ignore', 'pipe', 'inherit'] });
const output = async process => { let text = ''; process.stdout.on('data', c => { text += c; }); await once(process, 'close'); return text; };

test('four processes together cannot pass the shared budget or request limit', async () => {
  const path = newPath();
  open({ path });
  const results = await Promise.all([1, 2, 3, 4].map(n => output(child(path, `
    // A busy file refuses a request, which is safe. Try again so that a slow machine still gets an exact count.
    const settle = async work => { for (let i = 0; i < 50; i++) { try { return await work(); } catch { await new Promise(r => setTimeout(r, 20)); } } throw Error('still busy'); };
    let paid = 0, taken = 0;
    for (let i = 0; i < 15; i++) {
      if (await settle(() => store.ledger.reserve({ principal: 'p${n}', micros: 1, at: ${at} }))) paid++;
      if (await settle(() => store.quota.take('p${n}', ${at}))) taken++;
    }
    console.log(JSON.stringify({ paid, taken }));`))));
  const sum = key => results.map(r => JSON.parse(r)[key]).reduce((a, b) => a + b, 0);
  assert.equal(sum('paid'), 20);
  assert.equal(sum('taken'), 12);
});

test('a reservation survives a killed process and stays charged in full', async () => {
  const path = newPath();
  const process = child(path, `await store.ledger.reserve({ principal: 'a', micros: 7, at: ${at} }); console.log('reserved'); setInterval(() => {}, 1000);`);
  await once(process.stdout, 'data');
  process.kill('SIGKILL');
  await once(process, 'close');
  assert.deepEqual(open({ path }).ledger.totals(at), { day: 7, month: 7 });
});

test('an automatic stop holds after a restart and for another gateway', async () => {
  const path = newPath(), large = { principalDailyMicros: 1_000_000, dailyMicros: 1_000_000, monthlyMicros: 1_000_000 };
  const brief = { context: 'saas', goal: 'lead', friction: 'trust', evidence: 'none' };
  let calls = 0;
  const gateway = (store, usage) => createGateway({ authorize: () => true, provider: createMockProvider(() => { calls++; return usage ? { usage } : {}; }), ledger: store.ledger, stop: store.stop, isEnabled: () => true, now: () => at });
  const run = g => g(brief, new AbortController().signal, 'a');
  const first = open({ path, budget: large }), other = open({ path, budget: large });
  await run(gateway(first, { inputTokens: 700, outputTokens: 1501 }));
  await assert.rejects(run(gateway(other)), { code: 'DISABLED' });
  first.close(); other.close();
  await assert.rejects(run(gateway(open({ path, budget: large }))), { code: 'DISABLED' });
  assert.equal(calls, 1);
});

test('an unreadable stop switch blocks calls, and an unwritable one still stops this gateway', async () => {
  const brief = { context: 'saas', goal: 'lead', friction: 'trust', evidence: 'none' }, large = { principalDailyMicros: 1_000_000, dailyMicros: 1_000_000, monthlyMicros: 1_000_000 };
  let calls = 0;
  const make = stop => createGateway({ authorize: () => true, provider: createMockProvider(() => { calls++; return { usage: { inputTokens: 700, outputTokens: 1501 } }; }), ledger: createMemoryLedger(large), stop, isEnabled: () => true, now: () => at });
  const run = g => g(brief, new AbortController().signal, 'a');
  await assert.rejects(run(make({ isTripped: () => { throw Error('disk'); }, permit: () => true, trip() {} })), { code: 'DISABLED' });
  for (const permit of [() => { throw Error('disk'); }, () => 'true', () => false, () => Promise.resolve(true)]) await assert.rejects(run(make({ isTripped: () => false, permit, trip() {} })), { code: 'DISABLED' });
  assert.equal(calls, 0);
  let writable = false;
  const saved = [], g = make({ isTripped: () => false, permit: () => true, trip(reason) { if (!writable) throw Error('disk'); saved.push(reason); } });
  await run(g);
  await assert.rejects(run(g), { code: 'DISABLED' });
  assert.equal(calls, 1);
  // The stop is passed on to other processes as soon as the file can be written again, and only once.
  writable = true;
  for (let i = 0; i < 2; i++) await assert.rejects(run(g), { code: 'DISABLED' });
  assert.deepEqual(saved, ['USAGE_ABOVE_ESTIMATE']);
});

test('a locked file refuses instead of allowing', async () => {
  const path = newPath(), store = open({ path }), blocker = new DatabaseSync(path);
  blocker.exec('BEGIN IMMEDIATE');
  await assert.rejects(store.ledger.reserve({ principal: 'a', micros: 1, at }));
  await assert.rejects(store.quota.take('a', at));
  blocker.exec('ROLLBACK');
  blocker.close();
  assert.ok(await store.ledger.reserve({ principal: 'a', micros: 1, at }));
});

test('a process can start while another one is writing', async () => {
  const path = newPath(), store = open({ path }), blocker = new DatabaseSync(path);
  await store.ledger.reserve({ principal: 'a', micros: 1, at });
  blocker.exec('BEGIN IMMEDIATE');
  try { assert.equal(open({ path }).ledger.totals(at).day, 1); }
  finally { blocker.exec('ROLLBACK'); blocker.close(); }
});

test('the limits file and its side files are private, and an unsafe file or folder is refused', async () => {
  const home = join(temp, 'private');
  await mkdir(home, { mode: 0o700 });
  const at_ = name => join(home, name), refused = path => assert.throws(() => openSqliteLimits({ path, budget, quota }), /UNSAFE_LIMITS_FILE/);
  const store = open({ path: at_('good.db') });
  await store.ledger.reserve({ principal: 'a', micros: 1, at });
  assert.deepEqual((await readdir(home)).sort(), ['good.db', 'good.db-shm', 'good.db-wal']);
  for (const name of await readdir(home)) assert.equal((await stat(at_(name))).mode & 0o777, 0o600, name);
  // A second connection in the same process is normal.
  assert.deepEqual(open({ path: at_('good.db') }).ledger.totals(at), { day: 1, month: 1 });

  await writeFile(at_('open.db'), '', { mode: 0o644 }); await chmod(at_('open.db'), 0o644);
  refused(at_('open.db'));
  assert.equal((await stat(at_('open.db'))).mode & 0o777, 0o644); // Refused, not quietly repaired.
  await symlink(at_('missing.db'), at_('link.db'));
  refused(at_('link.db'));
  await assert.rejects(stat(at_('missing.db')), { code: 'ENOENT' });
  await writeFile(at_('one.db'), '', { mode: 0o600 }); await link(at_('one.db'), at_('two.db'));
  refused(at_('one.db'));
  await mkdir(at_('folder.db'));
  refused(at_('folder.db'));
  for (const suffix of ['-wal', '-shm', '-journal']) {
    await symlink(at_('elsewhere'), at_('side' + suffix + '.db' + suffix));
    refused(at_('side' + suffix + '.db'));
    await writeFile(at_('loose' + suffix + '.db' + suffix), ''); await chmod(at_('loose' + suffix + '.db' + suffix), 0o666);
    refused(at_('loose' + suffix + '.db'));
  }

  // Others can write to the folder, or to one above it, so they could swap the file.
  await mkdir(at_('shared')); await mkdir(at_('shared/inner'), { mode: 0o700 });
  await chmod(at_('shared'), 0o777);
  refused(at_('shared/x.db')); refused(at_('shared/inner/x.db'));
  await chmod(at_('shared'), 0o1777); // Sticky, like /tmp: safe above the folder, not as the folder.
  refused(at_('shared/x.db'));
  open({ path: at_('shared/inner/x.db') });
});

test('a file with other contents is refused and left alone', async () => {
  for (const setup of ['CREATE TABLE other (x)', 'CREATE TABLE reservation (id TEXT)', 'PRAGMA user_version = 4', 'PRAGMA user_version = 6']) {
    const path = newPath(), db = new DatabaseSync(path);
    db.exec(setup); db.close(); await chmod(path, 0o600);
    assert.throws(() => openSqliteLimits({ path, budget, quota }), /UNSUPPORTED_LIMITS_FILE/);
    const after = new DatabaseSync(path);
    assert.equal(after.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'stop_event'").get().n, 0);
    after.close();
  }
});

test('reservation history cannot be rewritten', async () => {
  const path = newPath(), store = open({ path }), id = await store.ledger.reserve({ principal: 'a', micros: 7, at });
  const db = new DatabaseSync(path), change = sql => () => db.prepare('UPDATE reservation SET ' + sql).run();
  for (const sql of ["month = '2020-01'", "day = '2020-01-01'", "principal = 'b'", 'reserved = 0', 'reserved_at = 0', "id = 'x'"]) assert.throws(change(sql), /RESERVATION_FIXED/, sql);
  assert.equal(store.stop.permit(id), true);
  assert.throws(change('permitted = 0'), /RESERVATION_FIXED/);
  await store.ledger.settle(id, 9);
  assert.throws(change('actual = 0'), /RESERVATION_FIXED/);
  const { reserved_at, month, reserved, permitted, actual } = db.prepare('SELECT * FROM reservation').get();
  assert.deepEqual({ reserved_at, month, reserved, permitted, actual }, { reserved_at: at, month: '2026-12', reserved: 7, permitted: 1, actual: 9 });
  db.close();
});

test('a permit is for one open reservation and one call', async () => {
  const store = open(), id = await store.ledger.reserve({ principal: 'a', micros: 1, at }), done = await store.ledger.reserve({ principal: 'a', micros: 1, at });
  assert.equal(store.stop.permit(id), true);
  assert.throws(() => store.stop.permit(id), /RESERVATION_NOT_OPEN/);
  await store.ledger.settle(done, 0);
  assert.throws(() => store.stop.permit(done), /RESERVATION_NOT_OPEN/);
  assert.throws(() => store.stop.permit('unknown'), /RESERVATION_NOT_OPEN/);
});

test('a stop from another process between the last read and the permit prevents the call', async () => {
  const path = newPath(), large = { principalDailyMicros: 1_000_000, dailyMicros: 1_000_000, monthlyMicros: 1_000_000 }, store = open({ path, budget: large });
  let calls = 0, lastRead = null;
  // The other process trips the stop at the worst moment: this gateway has just read "not stopped".
  const stop = { ...store.stop, permit: id => {
    lastRead = store.stop.isTripped();
    const other = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script(path, "store.stop.trip('OPERATOR'); store.close();")]);
    assert.equal(other.status, 0, String(other.stderr));
    return store.stop.permit(id);
  } };
  const g = createGateway({ authorize: () => true, provider: createMockProvider(() => { calls++; return {}; }), ledger: store.ledger, stop, isEnabled: () => true, now: () => at });
  await assert.rejects(g({ context: 'saas', goal: 'lead', friction: 'trust', evidence: 'none' }, new AbortController().signal, 'a'), { code: 'DISABLED' });
  assert.equal(lastRead, false);
  assert.equal(calls, 0);
  assert.equal(store.ledger.totals(at).day, 0);
});

test('while processes race, no permit is asked for and granted after a stop has returned', async () => {
  const path = newPath(), watcher = open({ path });
  // hrtime is one monotonic clock for every process on the machine.
  const workers = [1, 2, 3].map(n => output(child(path, `
    let lastGranted = 0n, granted = 0, refused = 0;
    const until = Date.now() + 20_000;
    while (refused < 3 && Date.now() < until) {
      try {
        const id = await store.ledger.reserve({ principal: 'p${n}', micros: 0, at: ${at} });
        const asked = process.hrtime.bigint();
        if (store.stop.permit(id)) { granted++; lastGranted = asked; } else refused++;
      } catch (error) { if (!/locked|busy/i.test(error.message)) throw error; }
      await new Promise(r => setTimeout(r, 1));
    }
    console.log(JSON.stringify({ granted, refused, lastGranted: String(lastGranted) }));`)));
  const permits = new DatabaseSync(path);
  for (let i = 0; i < 1000 && permits.prepare('SELECT COUNT(DISTINCT principal) AS n FROM reservation WHERE permitted = 1').get().n < 3; i++) await new Promise(r => setTimeout(r, 10));
  permits.close();
  for (let i = 0; ; i++) { try { watcher.stop.trip('OPERATOR'); break; } catch (error) { if (i > 50) throw error; } }
  const stopped = process.hrtime.bigint();
  for (const result of (await Promise.all(workers)).map(r => JSON.parse(r))) {
    assert.ok(result.granted > 0 && result.refused === 3, JSON.stringify(result));
    assert.ok(BigInt(result.lastGranted) < stopped);
  }
});

const cli = (...args) => { const r = spawnSync(process.execPath, ['--no-warnings', 'scripts/ai-limits.mjs', ...args], { encoding: 'utf8', timeout: 20_000 }); return { code: r.status, out: r.stdout, err: r.stderr }; };

test('operator: sees spending, stops every process, and clears only the newest stop with a note', async () => {
  const path = newPath(), now = Date.now(), store = open({ path, budget: { principalDailyMicros: 9_000_000, dailyMicros: 9_000_000, monthlyMicros: 9_000_000 } });
  const reserve = (micros, principal = 'secret-caller') => store.ledger.reserve({ principal, micros, at: now });
  const done = await reserve(2_000_000), lost = await reserve(1_500_000), waiting = await reserve(0);
  store.stop.permit(done); store.stop.permit(lost);
  await store.ledger.settle(done, 1_000_001);
  let r = cli('status', path);
  assert.equal(r.code, 0, r.err);
  for (const text of [/not stopped by this file/, /\$2\.500001 charged, 2 calls permitted/, /Calls with unknown cost: 1, charged at the full estimate of \$1\.500000/]) assert.match(r.out, text);
  assert.doesNotMatch(r.out, /secret-caller/);
  assert.match(cli('clear', path, '1', 'OPERATOR', 'nothing to clear here').err, /not stopped/);

  r = cli('stop', path);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /AI calls: STOPPED/);
  assert.equal(store.stop.permit(waiting), false);
  // Another cause arrives after the person looked. The number and the reasons both have to match.
  store.stop.trip('COST_NOT_RECORDED');
  const note = 'Disk was full. Freed space and checked the bill.', clear = (...args) => cli('clear', path, ...args);
  assert.match(clear('1', 'OPERATOR', note).err, /not the number of the newest stop/);
  for (const reasons of ['OPERATOR', 'COST_NOT_RECORDED', 'COST_NOT_RECORDED,OPERATOR,CLOCK_JUMPED', '', 'OPERATOR,OPERATOR']) assert.match(clear('2', reasons, note).err, /Name every reason/, reasons);
  for (const bad of ['', 'short', 'two\nlines of text', ' outer space here', 'x'.repeat(301), 'hidden \u202e text here']) assert.match(clear('2', 'OPERATOR,COST_NOT_RECORDED', bad).err, /one line of 10 to 300/);
  // The cost of one call is unknown. Going on needs the exact number, and frees no budget.
  assert.match(clear('2', 'OPERATOR,COST_NOT_RECORDED', note).err, /cost of some calls is unknown/);
  assert.match(clear('2', 'OPERATOR,COST_NOT_RECORDED', note, '--accept-unknown-costs', '2').err, /cost of some calls is unknown/);
  assert.equal(store.stop.isTripped(), true);
  const before = store.ledger.totals(now);
  r = clear('2', 'OPERATOR,COST_NOT_RECORDED', note, '--accept-unknown-costs', '1');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /  3  .+ cleared: Disk was full\. .+ \(accepted 1 calls with unknown cost, charged at \$1\.500000\)/);
  assert.match(r.out, /Calls with unknown cost: 1, charged at the full estimate of \$1\.500000/);
  assert.deepEqual(store.ledger.totals(now), before);
  assert.equal(store.stop.permit(waiting), true);
  await store.ledger.settle(waiting, 0);

  // Reconciling needs a stop, one open call and a note. It does not end the stop.
  const bill = 'Provider bill for December, line 4';
  assert.match(cli('reconcile', path, lost, '0.25', bill).err, /not stopped/);
  assert.equal(cli('stop', path).code, 0);
  for (const [call, amount, why, expected] of [[done, '0.25', bill, /not a call with an unknown cost/], ['unknown', '0.25', bill, /not a call with an unknown cost/], [lost, '0.25', 'short', /one line/],
    [lost, '-1', bill, /^Usage/], [lost, '0.1234567', bill, /^Usage/], [lost, '1e3', bill, /^Usage/]]) assert.match(cli('reconcile', path, call, amount, why).err, expected);
  r = cli('reconcile', path, lost, '0.25', bill);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /AI calls: STOPPED/);
  assert.match(r.out, /\$1\.250001 charged/);
  assert.ok(r.out.includes('reconciled: ' + bill + ' (call ' + lost + ' of ' + new Date(now).toISOString().slice(0, 10) + ', $0.250000 instead of the $1.500000 estimate)'));
  assert.match(r.out, /a lower one frees budget/);
  await assert.rejects(store.ledger.settle(lost, 7), /RESERVATION_SETTLED/);
  // Reconciling does not change the number of the stop, and accepting calls that do not exist is refused.
  assert.match(clear('4', 'OPERATOR', note, '--accept-unknown-costs', '1').err, /unknown/);
  assert.equal(clear('4', 'OPERATOR', note).code, 0);

  // The history cannot be edited, and the gateway's store cannot clear.
  const raw = new DatabaseSync(path);
  for (const sql of ['DELETE FROM stop_event', "UPDATE stop_event SET kind = 'cleared'"]) assert.throws(() => raw.exec(sql), /STOP_EVENT_FIXED/);
  raw.close();
  for (const gate of [store, store.stop]) assert.ok(!('clear' in gate) && !('reconcile' in gate));
});

test('operator: a repeated stop from another process cannot be cleared with the earlier number', () => {
  const path = newPath(), store = open({ path }), note = 'I looked at the first stop only';
  for (const again of [() => cli('stop', path), () => store.stop.trip('OPERATOR')]) {
    assert.equal(cli('stop', path).code, 0);
    const seen = /before clearing stop (\d+)\./.exec(cli('status', path).out)[1];
    again();
    assert.match(cli('clear', path, seen, 'OPERATOR', note).err, /not the number of the newest stop/);
    assert.equal(store.stop.isTripped(), true);
    const newest = /OPERATOR: 2 times.+before clearing stop (\d+)\./s.exec(cli('status', path).out)[1];
    assert.ok(Number(newest) > Number(seen));
    assert.equal(cli('clear', path, newest, 'OPERATOR', note).code, 0);
    assert.equal(cli('clear', path, newest, 'OPERATOR', note).code, 1);
  }
  // An automatic reason that comes back is a new stop as well, and all reasons stay visible.
  for (let i = 0; i < 25; i++) store.stop.trip(i === 0 ? 'CLOCK_JUMPED' : 'USAGE_ABOVE_ESTIMATE');
  assert.match(cli('status', path).out, /USAGE_ABOVE_ESTIMATE: 24 times[^]+CLOCK_JUMPED: 1 time,/);
});

test('a call with an unknown cost stays on record past the retention limit until it is reconciled', async () => {
  const path = newPath(), store = open({ path }), month = n => Date.UTC(2024, n, 1);
  const reserve = (micros, n) => store.ledger.reserve({ principal: 'a', micros, at: month(n) });
  const [lost, late, settled, unsent] = [await reserve(5, 0), await reserve(3, 0), await reserve(1, 0), await reserve(1, 0)];
  for (const id of [lost, late, settled]) assert.equal(store.stop.permit(id), true);
  await store.ledger.settle(settled, 1);
  store.stop.trip('OPERATOR');
  const operator = openOperatorLimits(path), note = 'Accepted while waiting for the bill';
  operator.clear(1, ['OPERATOR'], note, 2);
  // January 2024 leaves the 13 newest months here, and more months follow.
  for (let n = 1; n <= 30; n++) await reserve(1, n);
  await assert.rejects(store.ledger.settle(settled, 1), /RESERVATION_UNKNOWN/);
  await assert.rejects(store.ledger.settle(unsent, 0), /RESERVATION_UNKNOWN/);
  let s = operator.status(month(30));
  assert.deepEqual([s.openCalls, s.openMicros, s.oldestOpen.map(c => c.call).sort()], [2, 8, [lost, late].sort()]);
  assert.deepEqual(store.ledger.totals(month(0)), { day: 8, month: 8 });
  assert.deepEqual(store.ledger.totals(month(17)), { day: 0, month: 0 });
  assert.deepEqual(store.ledger.totals(month(18)), { day: 1, month: 1 });
  // They still block the next clearing. A cost that arrives late is still accepted, once.
  await store.ledger.settle(late, 2);
  store.stop.trip('OPERATOR');
  assert.throws(() => operator.clear(3, ['OPERATOR'], note), /UNRESOLVED_CALLS/);
  const raw = new DatabaseSync(path);
  assert.throws(() => raw.exec('DELETE FROM reservation'), /RESERVATION_UNRESOLVED/);
  raw.close();
  operator.reconcile(lost, 4, 'Provider bill for January 2024');
  // Once settled, the calls follow normal retention, but the event keeps what was changed.
  await reserve(1, 31);
  s = operator.status(month(31));
  assert.equal(s.openCalls, 0);
  assert.equal(store.ledger.totals(month(0)).month, 0);
  const event = s.events.find(e => e.kind === 'reconciled');
  assert.deepEqual([event.reservation, event.micros, event.reserved, event.reserved_at], [lost, 4, 5, month(0)]);
  operator.close();
});

test('a gateway that stopped itself records every reason and stays stopped after a clearing', async () => {
  const brief = { context: 'saas', goal: 'lead', friction: 'trust', evidence: 'none' }, large = { principalDailyMicros: 9_000_000, dailyMicros: 9_000_000, monthlyMicros: 9_000_000 };
  const path = newPath(), store = open({ path, budget: large });
  let saves = false;
  const ledger = { ...store.ledger, settle: async () => { throw Error('disk'); } };
  const stop = { ...store.stop, trip: reason => { if (!saves) throw Error('disk'); store.stop.trip(reason); } };
  const make = parts => createGateway({ authorize: () => true, provider: createMockProvider(() => ({ usage: { inputTokens: 700, outputTokens: 1501 } })), isEnabled: () => true, now: () => at, ...parts });
  const run = g => g(brief, new AbortController().signal, 'a'), g = make({ ledger, stop });
  await run(g);
  saves = true;
  await assert.rejects(run(g), { code: 'DISABLED' });
  const operator = openOperatorLimits(path), { causes } = operator.status(at);
  assert.deepEqual(causes.map(c => c.reason).sort(), ['COST_NOT_RECORDED', 'USAGE_ABOVE_ESTIMATE']);
  operator.clear(causes[0].newest, causes.map(c => c.reason), 'Fixed the disk and the estimate', 1);
  operator.close();
  await assert.rejects(run(g), { code: 'DISABLED' });
  await run(make({ ledger: store.ledger, stop: store.stop }));
});

test('operator: a wrong path, file or command never looks like a stop and changes nothing', async () => {
  const missing = newPath();
  assert.match(cli('stop', missing).err, /no limits file .* Nothing was created/);
  await assert.rejects(stat(missing), { code: 'ENOENT' });
  const foreign = newPath(), made = new DatabaseSync(foreign);
  made.exec('CREATE TABLE other (x)'); made.close(); await chmod(foreign, 0o600);
  const before = await readFile(foreign);
  assert.match(cli('stop', foreign).err, /not a limits file/);
  assert.deepEqual(await readFile(foreign), before);
  const text = newPath(); await writeFile(text, 'plain text, not a database', { mode: 0o600 });
  assert.match(cli('stop', text).err, /Do not assume that anything was stopped/);
  const loose = newPath(); open({ path: loose }).close(); await chmod(loose, 0o644);
  assert.match(cli('stop', loose).err, /can be changed by another account/);
  for (const args of [[], ['status'], ['stop', loose, 'extra'], ['clear', loose, 'one', 'OPERATOR', 'a long enough note'], ['clear', loose, '1'], ['clear', loose, '1', 'OPERATOR', 'a long enough note', '--accept-unknown-costs', '0'], ['constructor', loose], ['resume', loose]]) {
    const r = cli(...args); assert.equal(r.code, 1); assert.match(r.err, /^Usage/); assert.equal(r.out, '');
  }
});

test('operator: a stop waits for a busy file instead of failing', async () => {
  const path = newPath(), store = open({ path });
  const script = "import { DatabaseSync } from 'node:sqlite'; const d = new DatabaseSync(process.argv[1]); d.exec('BEGIN IMMEDIATE'); console.log('held'); setTimeout(() => { d.exec('COMMIT'); d.close(); }, 1000);";
  const holder = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', script, path]);
  await once(holder.stdout, 'data');
  const operator = openOperatorLimits(path);
  operator.stop(); operator.close();
  assert.equal(store.stop.isTripped(), true);
  if (holder.exitCode === null) await once(holder, 'exit');
});
