import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allowLeaveOnce,
  clearUnsaved,
  confirmLeave,
  consumeLeaveAllowance,
  hasUnsaved,
  setUnsaved,
  shouldGuardNavigation,
} from '../src/lib/unsavedGuard.js';

test('registry tracks dirty pages independently', () => {
  setUnsaved('a', true);
  setUnsaved('b', true);
  assert.equal(hasUnsaved(), true);
  setUnsaved('a', false);
  assert.equal(hasUnsaved(), true);
  clearUnsaved('b');
  assert.equal(hasUnsaved(), false);
});

test('confirmLeave only asks when something is unsaved', () => {
  let asked = 0;
  const yes = () => { asked += 1; return true; };
  assert.equal(confirmLeave('msg', yes), true);
  assert.equal(asked, 0);

  setUnsaved('doc', true);
  assert.equal(confirmLeave('msg', () => false), false);
  assert.equal(consumeLeaveAllowance(), false);
  assert.equal(confirmLeave('msg', yes), true);
  assert.equal(asked, 1);
  // Confirming arms exactly one follow-up navigation (popstate or
  // beforeunload) so the user is not prompted twice for one leave.
  assert.equal(consumeLeaveAllowance(), true);
  assert.equal(consumeLeaveAllowance(), false);
  clearUnsaved('doc');
});

test('leave allowance expires instead of suppressing later prompts', () => {
  allowLeaveOnce(1000);
  assert.equal(consumeLeaveAllowance(1500), true);
  allowLeaveOnce(1000);
  assert.equal(consumeLeaveAllowance(2001), false);
  assert.equal(consumeLeaveAllowance(2002), false);
});

const click = (overrides) => ({
  href: '/dice',
  currentHref: 'https://nukuhack.github.io/document',
  button: 0,
  modified: false,
  target: null,
  download: false,
  ...overrides,
});

test('link clicks that leave the page are guarded', () => {
  assert.equal(shouldGuardNavigation(click({})), true);
  assert.equal(shouldGuardNavigation(click({ href: 'https://example.com/' })), true);
  assert.equal(shouldGuardNavigation(click({ href: '/document/extra' })), true);
});

test('clicks that cannot lose work are not guarded', () => {
  assert.equal(shouldGuardNavigation(click({ href: '/document' })), false);
  assert.equal(shouldGuardNavigation(click({ href: '#md-heading' })), false);
  assert.equal(shouldGuardNavigation(click({ href: '/document?x=1' })), false);
  assert.equal(shouldGuardNavigation(click({ target: '_blank' })), false);
  assert.equal(shouldGuardNavigation(click({ modified: true })), false);
  assert.equal(shouldGuardNavigation(click({ button: 1 })), false);
  assert.equal(shouldGuardNavigation(click({ download: true })), false);
  assert.equal(shouldGuardNavigation(click({ href: 'mailto:a@b.c' })), false);
  assert.equal(shouldGuardNavigation(click({ href: '' })), false);
  assert.equal(shouldGuardNavigation(click({ href: null })), false);
});
