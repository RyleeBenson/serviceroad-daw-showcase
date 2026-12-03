// Execute the pinned Playwright label-text functions with minimal synthetic DOM
// objects. This isolates the exact-label regression; it is NOT a browser pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {compile} from 'svelte/compiler';
const require=createRequire(import.meta.url),playwrightRequire=createRequire(require.resolve('playwright'));
const core=path.dirname(playwrightRequire.resolve('playwright-core'));
const bundle=await readFile(path.join(core,'lib/coreBundle.js'),'utf8');
const literal=bundle.match(/source4 = ('(?:\\.|[^'\\])*');/s)?.[1];
assert.ok(literal,'Pinned Playwright injected-script source is available');
const injected=vm.runInNewContext(literal);
const ast=ts.createSourceFile('playwright-injected.js',injected,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const names=['normalizeWhiteSpace','shouldSkipForTextMatching','elementText','getAriaLabelledByElements','getElementLabels'];
const code=names.map(name=>{
  const fn=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
  assert.ok(fn,`Pinned Playwright function ${name}`);return fn.getText(ast);
}).join('\n');
const engine=vm.createContext({normalizedWhitespaceCache:undefined,HTMLInputElement:class{},Node:{TEXT_NODE:3,COMMENT_NODE:8,ELEMENT_NODE:1}});
vm.runInContext(code,engine);
const component=await readFile(new URL('../src/lib/workspace/CanonicalGeneratedPreview.svelte',import.meta.url),'utf8');
const browser=await readFile(new URL('./browser/canonical-preview.mjs',import.meta.url),'utf8');
function element(nodeName,children=[],attributes={}){
  const node={nodeType:1,nodeName,ownerDocument:{head:null},firstChild:children[0]??null,getAttribute:key=>Object.hasOwn(attributes,key)?attributes[key]:null};
  children.forEach((child,index)=>child.nextSibling=children[index+1]??null);return node;
}
const text=nodeValue=>({nodeType:3,nodeValue});
function labeledSelect(name,options,attributes={}){
  const select=element('SELECT',options.map(option=>element('OPTION',[text(option)])),attributes);
  const label=element('LABEL',[text(name),select]);select.labels=[label];return select;
}
const labels=select=>Array.from(engine.getElementLabels(new Map(),select),label=>label.normalized);
test('canonical preview compiles without weakening the exact browser selectors',()=>{
  compile(component,{filename:'CanonicalGeneratedPreview.svelte',generate:false});
  for(const name of ['Melody voice','Purpose','Harmony'])assert.ok(browser.includes(`getByLabel('${name}',{exact:true})`));
});
for(const name of ['Melody voice','Purpose','Harmony']){
  test(`wrapping ${name} label includes descendant option text in pinned Playwright`,()=>{
    const names=labels(labeledSelect(name,['Choose an option','Saved choice']));assert.equal(names.length,1);assert.notEqual(names[0],name);assert.ok(names[0].includes('Saved choice'));
  });
  test(`${name} exact accessible label stays stable as saved options change`,()=>{
    const attributes=component.match(new RegExp(`<label>${name}<select\\s+([^>]+)>`))?.[1];assert.ok(attributes,`${name} select exists`);
    const ariaLabel=attributes.match(/aria-label="([^"]+)"/)?.[1];assert.equal(ariaLabel,name,'accessible name matches visible label text');
    for(const options of [[],['Choose a saved voice','Lead voice · vocal'],['Updated saved choice','Another option']])assert.deepEqual(labels(labeledSelect(name,options,{'aria-label':ariaLabel})),[name]);
  });
}
