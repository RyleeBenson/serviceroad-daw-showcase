import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
const component = readFileSync(new URL('../src/lib/workspace/RationalComposition.svelte', import.meta.url), 'utf8').split('<style>')[1];
function rule(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]+)\\}`))?.[1];
  assert.ok(body, `CSS rule exists: ${selector}`);
  return Object.fromEntries([...body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].map(([, name, value]) => [name, value.trim()]));
}
function resolve(value, variables) {
  for (let i = 0; value.includes('var(') && i < 10; i++) value = value.replace(/var\((--[\w-]+)(?:,\s*([^()]+))?\)/g, (_, name, fallback) => {
    assert.ok(variables[name] || fallback, `Missing theme variable ${name}`);
    return variables[name] || fallback;
  });
  assert.match(value, /^#[a-f\d]{3}(?:[a-f\d]{3})?$/i);
  return value;
}
function luminance(hex) {
  const full = hex.length === 4 ? [...hex.slice(1)].map(c => c + c).join('') : hex.slice(1);
  const linear = full.match(/../g).map(c => parseInt(c, 16) / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return linear.reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
}
for (const theme of ['light', 'dark']) test(`composition editor text remains legible in the ${theme} theme`, () => {
  const root = { ...rule(app, ':root'), ...(theme === 'light' ? rule(app, ':root[data-theme="light"]') : {}) };
  const editor = rule(component, '.rational-composition');
  const variables = { ...root, ...Object.fromEntries(Object.entries(editor).filter(([name]) => name.startsWith('--'))) };
  const cases = [
    ['editor heading', editor.color, root['--card-bg']],
    ['active input/select', rule(component, 'select, input').color, rule(component, 'select, input').background],
    ['labels on metadata panels', rule(component, '.metadata-fields label').color, rule(component, '.metadata-card').background],
    ['event labels', rule(component, '.sound-field').color, root['--card-bg']],
    ['error feedback', rule(component, '.message.error').color, root['--card-bg']],
    ['remove control', rule(component, '.remove').color, rule(component, 'button').background],
  ];
  for (const [name, foreground, background] of cases) {
    const fg = resolve(foreground, variables), bg = resolve(background, variables);
    const [low, high] = [luminance(fg), luminance(bg)].sort((a, b) => a - b);
    const contrast = (high + .05) / (low + .05);
    assert.ok(contrast >= 4.5, `${theme} ${name}: ${fg} on ${bg} has ${contrast.toFixed(2)}:1 contrast`);
  }
});
