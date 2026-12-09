import { describe, expect, test } from 'bun:test';
import { displayUrl, lastDeliveryText, webhookUrlProblem } from '../../src/lib/webhooks';

describe('webhooks', () => {
  test('accepts https and this computer only', () => {
    for (const ok of [
      'https://example.com/hook',
      ' https://a.example:8443/x?y=1 ',
      'http://localhost:5678/webhook',
      'http://127.0.0.1:3000/',
      'http://127.8.9.1/',
      'http://[::1]:3000/',
    ]) {
      expect(webhookUrlProblem(ok)).toBeNull();
    }
    expect(webhookUrlProblem('')).toBe('Enter an address.');
    expect(webhookUrlProblem('example.com/hook')).toBe('That is not a valid address.');
    expect(webhookUrlProblem('http://example.com/hook')).toBe(
      'Use an https:// address. http:// is only allowed for localhost.',
    );
    expect(webhookUrlProblem('http://192.168.1.20/hook')).toContain('https://');
    expect(webhookUrlProblem('ftp://example.com/')).toBe('The address must start with https://.');
    expect(webhookUrlProblem('https://user:pass@example.com/')).toBe(
      "The address can't contain a user name or password.",
    );
  });

  test('hides the query when showing an address', () => {
    expect(displayUrl('https://example.com/hook?token=abc')).toBe('https://example.com/hook?…');
    expect(displayUrl('https://example.com/hook')).toBe('https://example.com/hook');
    expect(displayUrl('not a url')).toBe('not a url');
  });

  test('describes the last delivery', () => {
    expect(lastDeliveryText(null)).toBeNull();
    expect(lastDeliveryText('204')).toBe('Last delivery succeeded');
    expect(lastDeliveryText('404')).toBe('Last delivery failed (404)');
    expect(lastDeliveryText("Couldn't connect")).toBe("Last delivery failed: couldn't connect");
  });
});
