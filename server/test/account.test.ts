import './env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStatus, safeLoginUrl } from '../src/claude/account.js';

test('parseStatus: üyelik özeti çıkarır, orgId/belirteç sızdırmaz', () => {
  const a = parseStatus(
    JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', email: 'a@b.co', orgName: 'Org', orgId: 'secret', loginExpiresAt: '2026-12-14T00:00:00Z' }),
  );
  assert.equal(a.loggedIn, true);
  assert.equal(a.plan, 'pro');
  assert.equal(a.email, 'a@b.co');
  assert.ok(!('orgId' in a));
});

test('parseStatus: bozuk çıktı oturum kapalı sayılır', () => {
  assert.equal(parseStatus('hata').loggedIn, false);
  assert.equal(parseStatus(JSON.stringify({ loggedIn: false })).loggedIn, false);
});

test('safeLoginUrl: yalnızca Anthropic/Claude adresleri', () => {
  assert.equal(safeLoginUrl('Open https://claude.ai/oauth/authorize?x=1 now'), 'https://claude.ai/oauth/authorize?x=1');
  assert.equal(safeLoginUrl('https://evil.example.com/claude.ai'), null);
  assert.equal(safeLoginUrl('https://claude.ai.evil.com/x'), null);
});
