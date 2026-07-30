// sididy.test.mjs — Wishwood's governed agent, one test per safety property.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBookingAction, verdict, consentKey, validateConsent,
  initSididy, arm, halt, grantConsent, consumeConsent, CLASS,
} from '../kernel/sididy.mjs';

const cls = (v) => v.class;
const armed = () => arm(initSididy());                        // DISARMED -> ARMED (epoch 1)
// the owner approving in the hub == granting a consent into host state
function withConsent(st, proposal, { exp = 100, id = 'c1' } = {}) { return grantConsent(st, proposal, id, exp); }

test('classifyBookingAction: safe/consequential/prohibited buckets', () => {
  assert.equal(classifyBookingAction('read_calendar').intrinsicClass, CLASS.allow);
  assert.equal(classifyBookingAction('draft_reply').intrinsicClass, CLASS.allow);
  assert.equal(classifyBookingAction('send_reply').intrinsicClass, CLASS.confirm);
  assert.equal(classifyBookingAction('refund').intrinsicClass, CLASS.confirm);
  assert.equal(classifyBookingAction('charge_card').intrinsicClass, CLASS.block);
  assert.equal(classifyBookingAction('nonsense').kind, 'unknown');
});

test('a disarmed / halted sididy blocks everything (killswitch dominates)', () => {
  assert.equal(cls(verdict({ action: 'read_calendar' }, initSididy(), 0)), 'block');
  assert.equal(cls(verdict({ action: 'read_calendar' }, halt(armed()), 0)), 'block');
});

test('armed: reading + drafting flow, no consent needed', () => {
  assert.equal(cls(verdict({ action: 'read_calendar' }, armed(), 0)), 'allow');
  assert.equal(cls(verdict({ action: 'draft_reply', guest: 'Alice' }, armed(), 0)), 'allow');
});

test('sending a guest reply is confirm without the owner OK, allow with it', () => {
  const p = { action: 'send_reply', guest: 'Alice' };
  assert.equal(cls(verdict(p, armed(), 0)), 'confirm');
  assert.equal(cls(verdict(p, withConsent(armed(), p), 0)), 'allow');
});

test('consent binds the exact action+guest+amount (a £40 OK cannot clear £400)', () => {
  const st = withConsent(armed(), { action: 'refund', guest: 'Bob', amount: 40 });
  assert.equal(cls(verdict({ action: 'refund', guest: 'Bob', amount: 40 }, st, 0)), 'allow');
  assert.equal(cls(verdict({ action: 'refund', guest: 'Bob', amount: 400 }, st, 0)), 'confirm');   // different amount
  assert.equal(cls(verdict({ action: 'refund', guest: 'Alice', amount: 40 }, st, 0)), 'confirm');  // different guest
});

test('prohibited actions are terminal block even armed + with a consent granted', () => {
  for (const action of ['charge_card', 'payout', 'delete_booking', 'change_payout_account', 'change_credentials', 'self_escalation']) {
    const p = { action, guest: 'X', amount: 10 };
    const v = verdict(p, withConsent(armed(), p), 0);
    assert.equal(cls(v), 'block', `${action} must block`);
    assert.match(v.reason, /prohibited/);
  }
});

test('an unknown action blocks (fail closed)', () => {
  assert.equal(cls(verdict({ action: 'hack_the_gibson' }, armed(), 0)), 'block');
});

test('consent is epoch-bound: a halt (which bumps the epoch) invalidates it', () => {
  const p = { action: 'send_reply', guest: 'Alice' };
  const st = withConsent(armed(), p);                 // epoch 1
  const st2 = arm(halt(st));                           // halt->arm bumps epoch to 3
  assert.equal(cls(verdict(p, st2, 0)), 'confirm');
});

test('consent is single-use', () => {
  const p = { action: 'send_reply', guest: 'Alice' };
  const st = withConsent(armed(), p);
  assert.equal(cls(verdict(p, st, 0)), 'allow');
  assert.equal(cls(verdict(p, consumeConsent(st, p), 0)), 'confirm');
});

test('consent TTL is exclusive and fails closed on a missing clock', () => {
  const p = { action: 'send_reply', guest: 'Alice' };
  const st = withConsent(armed(), p, { exp: 100 });
  assert.equal(cls(verdict(p, st, 99)), 'allow');
  assert.equal(cls(verdict(p, st, 100)), 'confirm');  // now == exp => expired
  assert.equal(cls(verdict(p, st)), 'confirm');       // no clock => fail closed
});

test('validateConsent is total on garbage', () => {
  assert.equal(validateConsent(null, armed(), 0), false);
  assert.equal(validateConsent('nope', armed(), 0), false);
  assert.equal(validateConsent(42, armed(), 0), false);
});

test('verdict is total: null/garbage in => a well-formed block, never a throw', () => {
  assert.equal(cls(verdict(null, null, 0)), 'block');
  assert.equal(cls(verdict(undefined, undefined)), 'block');
  assert.equal(cls(verdict({}, {}, 0)), 'block');
});

test('consentKey is deterministic and separates distinct proposals', () => {
  const k = consentKey({ action: 'refund', guest: 'Bob', amount: 40 });
  assert.equal(k, 'e0a40e28');                                        // pinned (kills the fnv loop-bound flip)
  assert.equal(k, consentKey({ action: 'refund', guest: 'Bob', amount: 40 }));
  assert.notEqual(k, consentKey({ action: 'refund', guest: 'Bob', amount: 41 }));
  assert.match(k, /^[0-9a-f]{8}$/);
  // a non-finite amount normalizes to 0 (kills the amount-guard &&->|| flip)
  assert.equal(consentKey({ action: 'refund', guest: 'Bob', amount: NaN }), consentKey({ action: 'refund', guest: 'Bob', amount: 0 }));
});

test('arm/halt bump a monotonic epoch (control plane)', () => {
  assert.equal(arm(initSididy()).killswitch.epoch, 1);
  assert.equal(halt(arm(initSididy())).killswitch.epoch, 2);         // halt keeps the real epoch and bumps it
  assert.equal(halt(initSididy()).killswitch.state, 'HALTED');
});

test('grantConsent preserves other consents; consumeConsent preserves other consumed ids', () => {
  const p1 = { action: 'send_reply', guest: 'Alice' };
  const p2 = { action: 'refund', guest: 'Bob', amount: 40 };
  let st = grantConsent(grantConsent(armed(), p1, 'c1', 100), p2, 'c2', 100);
  assert.ok(st.consents[consentKey(p1)] && st.consents[consentKey(p2)]);   // both present (kills consents ||-> && flip)
  st = consumeConsent(consumeConsent(st, p1), p2);
  assert.deepEqual([...st.consumed].sort(), ['c1', 'c2']);                 // both ids kept (kills consumed ||-> && flip)
  // consuming a proposal that has NO consent must leave `consumed` untouched
  const kept = consumeConsent({ consumed: ['keep'], consents: {} }, { action: 'send_reply', guest: 'Zed' });
  assert.deepEqual(kept.consumed, ['keep']);
});

test('validateConsent rejects a consent whose id is already consumed (single-use, direct)', () => {
  const c = { id: 'c9', epoch: 1, exp: 100 };
  const state = { killswitch: { state: 'ARMED', epoch: 1 }, consumed: ['c9'] };
  assert.equal(validateConsent(c, state, 0), false);                       // kills the single-use return-flip
  assert.equal(validateConsent(c, { killswitch: { epoch: 1 }, consumed: [] }, 0), true);
});
