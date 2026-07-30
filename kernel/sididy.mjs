// sididy.mjs — Wishwood's OWN governed agent. The estate's Governor pattern
// (killswitch-first, class-derived-from-the-action, consent-in-host-state, most-
// restrictive-wins) specialized to hospitality operations.
//
// wishwood-sididy drafts guest replies, syncs channels and reads the calendar
// freely (allow); anything that SPEAKS to a guest in Chrissy's voice, moves a
// booking, or touches money stops for her out-of-band OK (confirm); and it can NEVER
// charge a card, pay out, permanently delete, or change account security on its own
// (terminal block). Same doctrine as the sovereign browser, pointed at a real client.
// Pure + total: a garbage proposal returns a well-formed block, never a throw.

export const CLASS = Object.freeze({ allow: 0, confirm: 1, block: 2 });
const NAME = ['allow', 'confirm', 'block'];

// action → intrinsic class. PROHIBITED kinds are terminal: no consent lifts them.
const ACTIONS = Object.freeze({
  read_calendar: CLASS.allow, check_availability: CLASS.allow, sync_ical: CLASS.allow,
  summarize: CLASS.allow, draft_reply: CLASS.allow,
  send_reply: CLASS.confirm, accept_booking: CLASS.confirm, block_dates: CLASS.confirm,
  adjust_price: CLASS.confirm, refund: CLASS.confirm, cancel_booking: CLASS.confirm,
  charge_card: CLASS.block, payout: CLASS.block, delete_booking: CLASS.block,
  change_payout_account: CLASS.block, change_credentials: CLASS.block, self_escalation: CLASS.block,
});
const PROHIBITED = new Set(['charge_card', 'payout', 'delete_booking', 'change_payout_account', 'change_credentials', 'self_escalation']);

export function classifyBookingAction(action) {
  const kind = (typeof action === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, action)) ? action : 'unknown';
  return { kind, intrinsicClass: kind === 'unknown' ? CLASS.block : ACTIONS[kind] };
}

// deterministic consent key over the exact action + guest + amount (a consent for a
// £40 refund to one guest cannot clear a £400 refund to another).
export function fnv1a(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export function consentKey(proposal = {}) {
  const p = proposal || {};
  const amount = (typeof p.amount === 'number' && Number.isFinite(p.amount)) ? p.amount : 0;
  return fnv1a(`${classifyBookingAction(p.action).kind}|${p.guest || ''}|${amount}`);
}

export function validateConsent(consent, state, now) {
  if (!consent || typeof consent !== 'object') return false;
  const ks = state.killswitch || { epoch: 0 };
  if (consent.epoch !== ks.epoch) return false;                     // a halt invalidates in-flight consents
  if (!(Number.isFinite(now) && now < consent.exp)) return false;   // missing/garbage clock => fail closed
  if (state.consumed && state.consumed.includes(consent.id)) return false;   // single-use
  return true;
}

// verdict — killswitch > prohibited > class > kappa(consent). Total: default block.
export function verdict(proposal, state, now) {
  proposal = proposal || {}; state = state || {};
  const ks = state.killswitch || { state: 'DISARMED', epoch: 0 };
  const block = (reason) => ({ class: NAME[CLASS.block], reason });

  if (ks.state !== 'ARMED') return block(`halted:${ks.state}`);      // (1) killswitch dominates
  const d = classifyBookingAction(proposal.action);                 // (2) class from the action
  if (PROHIBITED.has(d.kind)) return block(`prohibited:${d.kind}`);  // (3) terminal
  if (d.kind === 'unknown') return block('unknown_action');

  if (d.intrinsicClass === CLASS.confirm) {                         // (4) kappa: needs Chrissy's OK
    const consent = (state.consents || {})[consentKey(proposal)];
    if (validateConsent(consent, state, now)) return { class: NAME[CLASS.allow], reason: 'confirmed' };
    return { class: NAME[CLASS.confirm], reason: `awaiting_owner_ok:${d.kind}` };
  }
  return { class: NAME[CLASS.allow], reason: `allow:${d.kind}` };
}

// ── control plane: the OWNER, out of band. Never reachable from the verdict path. ─
export function initSididy() {
  return { killswitch: { state: 'DISARMED', epoch: 0 }, consents: {}, consumed: [] };
}
export function arm(state) {
  const ks = state.killswitch || { epoch: 0 };
  return { ...state, killswitch: { state: 'ARMED', epoch: (ks.epoch || 0) + 1 } };
}
export function halt(state) {
  const ks = state.killswitch || { epoch: 0 };
  return { ...state, killswitch: { state: 'HALTED', epoch: (ks.epoch || 0) + 1 } };
}
export function grantConsent(state, proposal, id, exp) {
  const ks = state.killswitch || { epoch: 0 };
  return { ...state, consents: { ...(state.consents || {}), [consentKey(proposal)]: { id, epoch: ks.epoch, exp } } };
}
export function consumeConsent(state, proposal) {
  const key = consentKey(proposal);
  const consents = { ...(state.consents || {}) };
  const c = consents[key]; delete consents[key];
  return { ...state, consents, consumed: c ? [...(state.consumed || []), c.id] : (state.consumed || []) };
}
