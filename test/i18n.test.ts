import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { messages, resolveLanguage, t } from '../src/core/i18n';

test('both languages expose the same keys and replace each numbered argument', () => {
  deepEqual(Object.keys(messages.en).sort(), Object.keys(messages['zh-cn']).sort());
  equal(t('en', 'staleNote', 'Network error', 'ETIMEDOUT', '12:00'), 'Last refresh failed (Network error: ETIMEDOUT). Data shown is from 12:00.');
  equal(t('zh-cn', 'staleNote', '网络错误', 'ETIMEDOUT', '12:00'), '最近一次刷新失败（网络错误：ETIMEDOUT），以上数据来自 12:00。');
  equal(t('en', 'resetTime', '{1}', 'literal'), '{1} (literal)');
  equal(resolveLanguage('auto', 'zh-tw'), 'zh-cn');
  equal(resolveLanguage('auto', 'fr'), 'en');
  equal(resolveLanguage('en', 'zh-cn'), 'en');
});
