import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Store,
  create,
  deadline,
  eligibility,
  refresh,
  results,
  settle,
  validate,
  vote,
} from '../src/model.ts';
import { ballot, card, command, editor, preview } from '../src/ui.ts';

const rules = {
  channel: '100',
  locale: 'zh-TW',
  zone: 'Asia/Taipei',
  anonymous: false,
  max: 2,
  title: '週末',
  description: '@everyone',
  options: ['A', 'B', 'C'],
  all: false,
  include: ['2', '3'],
  exclude: ['4'],
};
const roles = new Set(['2']);
const anon = { ...rules, anonymous: true };

test('Validate options, limits, explicit time offset and duration', () => {
  assert.equal(validate('X', ['A', 'B'], 2), true);
  for (const options of [['A'], ['A', ''], ['B', 'B'], Array.from({ length: 11 }, (_, i) => String(i))])
    assert.ok(!validate('X', options, 1));
  assert.ok(!validate('X', ['A', 'B'], 3));
  const now = Date.parse('2030-02-26T00:00Z');
  for (const value of ['4m', '31d', '2030-02-30T11:00Z', '2030-02-27T12:00'])
    assert.equal(deadline(value, now), null);
  assert.equal(deadline('5m', now), now + 300000);
  assert.equal(deadline('2030-02-27T08:00+08:00', now), deadline('24h', now));
});

test('P1 · any/all, exclusion, loss of role, suspension and withdrawal', () => {
  assert.equal(eligibility(rules, roles), undefined);
  assert.deepEqual(eligibility({ ...rules, all: true }, roles)?.roles, ['3']);
  assert.equal(eligibility(rules, new Set(['2', '3', '4']))?.key, 'blocked');
  const p = create(rules, 50);
  assert.equal(vote(p, '1', roles, [0], 1), 'saved');
  assert.equal(vote(p, '1', new Set(), [1], 2), 'missing');
  assert.deepEqual(p.counts, [1, 0, 0]);
  refresh(p, 10, true);
  assert.equal(vote(p, '2', roles, [0], 11), 'paused');
  assert.equal(vote(p, '1', new Set(), null, 12), 'withdrawn');
  assert.equal(p.voters, 0);
  assert.ok(refresh(p, 50));
  assert.equal(p.paused, true);
});

test('P2 · named replacement, invalid duplicate choice, retention and totals', () => {
  const p = create(rules, 100);
  vote(p, '1', roles, [0], 1);
  vote(p, '1', roles, [1], 2);
  assert.equal(vote(p, '1', roles, [2, 2], 3), 'invalid');
  assert.deepEqual(p.counts, [0, 1, 0]);
  assert.equal(p.voters, 1);
  assert.equal(results(p), null);
  settle(p, 100);
  assert.deepEqual(p.named, { '1': [1] });
  assert.equal(card(p).components.length, 1);
  refresh(p, 100 + 30 * 86400000);
  assert.equal(card(p).components.length, 0);
  assert.equal(p.named, undefined);
  assert.deepEqual(p.counts, [0, 1, 0]);
});

test('P3/P5 · atomic commit, restart, guild isolation, simultaneous submits and outage', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'poll-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new Store(dir);
  const initial = create(anon, 1000);
  initial.message = '123';
  db.save('11', initial);
  assert.throws(() => db.read('22', initial.id));
  const file = join(dir, '11', initial.id + '.json');
  const cast = (user: string) => {
    const p = db.read('11', initial.id);
    const result = vote(p, user, roles, [2], 999);
    if (result === 'saved') db.save('11', p);
    return result;
  };
  const submissions = await Promise.all(
    Array.from({ length: 100 }, (_, i) => Promise.resolve().then(() => cast(String(i % 99)))),
  );
  assert.equal(submissions.filter((r) => r === 'already').length, 1);
  const restarted = new Store(dir);
  const p = restarted.read('11', initial.id);
  assert.equal(vote(p, '1', roles, [1], 999), 'already');
  assert.equal(vote(p, '99', roles, [0], 1000), 'closed');
  assert.equal(p.named, undefined);
  assert.deepEqual(p.used, Array.from({ length: 99 }, (_, i) => String(i)).sort());
  assert.deepEqual(p.counts, [0, 0, 99]);
  assert.deepEqual(
    Object.keys(JSON.parse(readFileSync(file, 'utf8'))).sort(),
    Object.keys(initial).sort(),
  );
  assert.equal(refresh(p, 1001), true);
  assert.equal(refresh(p, 1002), false);
  assert.equal(p.used, undefined);
  p.message = '456';
  restarted.save('11', p);
  assert.deepEqual(new Store(dir).read('11', initial.id).counts, [0, 0, 99]);
  const another = create(anon, 2000);
  db.save('11', another);
  mkdirSync(join(dir, '11', another.id + '.json.tmp'));
  vote(another, '1', roles, [0], 1);
  assert.throws(() => db.save('11', another));
  assert.equal(db.read('11', another.id).voters, 0);
  assert.deepEqual(db.read('11', another.id).used, []);
});

test('P4 · hidden threshold, ties, no votes, void and multiple selection percentages', () => {
  const p = create(anon, 100);
  for (let n = 0; n < 2; n++) vote(p, String(n), roles, [0, 1], 10);
  const small = structuredClone(p);
  settle(small, 100);
  assert.equal(results(small), null);
  assert.equal(small.voters, 0);
  vote(p, '2', roles, [0, 1], 11);
  const tie = structuredClone(p);
  settle(tie, 100);
  assert.deepEqual(results(tie)?.leaders, [1, 2]);
  assert.equal(card(tie).components.length, 0);
  for (const [i, pick] of [[0, 2], [0, 2], [0], [0], [1], [1], [2]].entries())
    vote(p, String(i + 3), roles, pick, 12);
  settle(p, 100);
  assert.deepEqual(results(p), { total: 15, leaders: [1], percentages: ['70.0', '50.0', '30.0'] });
  const empty = create(rules, 10);
  settle(empty, 10);
  assert.deepEqual(results(empty)?.leaders, []);
  const invalid = create(rules, 10);
  vote(invalid, '1', roles, [1], 1);
  settle(invalid, 2, '3', 'mistake');
  assert.equal(results(invalid), null);
  assert.equal(invalid.named, undefined);
});

test('Discord payloads serialize in both locales, private selection never appears on live card', () => {
  assert.equal(command().name, 'poll');
  for (const locale of ['zh-TW', 'en']) {
    const p = create({ ...anon, locale }, 100);
    const d = { ...anon, owner: '1', duration: '24h', expires: 1 };
    assert.doesNotThrow(() => JSON.stringify(editor(locale, 'id', d)));
    assert.doesNotThrow(() => JSON.stringify(preview(locale, 'id', d, p)));
    const live = JSON.stringify(card(p));
    vote(p, '1234567', roles, [0], 1);
    assert.equal(JSON.stringify(card(p)), live);
    assert.equal(ballot(locale, p, ['1']).components[0].toJSON().components.length, 1);
    assert.deepEqual(card(p).allowedMentions, { parse: [] });
  }
});

test('Store.zone falls back to default on corrupt or invalid timezone file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'poll-zone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new Store(dir);
  assert.equal(db.zone('11'), 'Asia/Taipei');
  assert.equal(db.zone('11', 'UTC'), 'UTC');
  writeFileSync(join(dir, '11.json'), '{bad json', 'utf8');
  assert.equal(db.zone('11'), 'Asia/Taipei');
  writeFileSync(join(dir, '11.json'), JSON.stringify('Not/A_Zone'), 'utf8');
  assert.equal(db.zone('11'), 'Asia/Taipei');
});
