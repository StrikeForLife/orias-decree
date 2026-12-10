import assert from 'node:assert/strict';
import { test } from 'node:test';
import { infoMarkdown } from '../../dist/info-markdown.mjs';

test('CURRENT information formats workbook Markdown and escapes HTML in every supported form', () => {
  const escape = (text) =>
    text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const html = infoMarkdown(
    '## <span>檢定</span>\n- **<strong>加值</strong>**\n- `<svg>`\n\n1. 擲骰\n2. 結算\n\n<img src="example">',
    escape,
  );
  assert.equal(
    html,
    '<h4>&lt;span&gt;檢定&lt;/span&gt;</h4><ul><li><strong>&lt;strong&gt;加值&lt;/strong&gt;</strong></li><li><code>&lt;svg&gt;</code></li></ul><ol><li>擲骰</li><li>結算</li></ol><p>&lt;img src="example"&gt;</p>',
  );
});
