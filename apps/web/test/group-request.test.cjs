const test=require('node:test'),assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs'),Module=require('node:module'),path=require('node:path');
const load=(rel)=>{const file=path.resolve(__dirname,rel),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,file);return m.exports;};
const {browserKey,checkWhatsApp,whatsappLink}=load('../app/lib/group-request.ts');
const memory=()=>{const m=new Map();return {getItem:(k)=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)};};
test('one key per browser, kept; a damaged key is replaced',()=>{
  const s=memory();const a=browserKey(s);assert.match(a,/^[a-f0-9]{32}$/);assert.equal(browserKey(s),a);
  s.setItem('zb_group_key','bad key!');assert.notEqual(browserKey(s),'bad key!');
});
test('WhatsApp number check',()=>{
  assert.equal(checkWhatsApp('+91 98470 12345'),null);assert.equal(checkWhatsApp('9847012345'),null);
  assert.match(checkWhatsApp('12345'),/valid WhatsApp number/);
});
test('WhatsApp link carries the request',()=>{
  const u=whatsappLink('https://wa.me/919846606758',{requestNo:'GR1001',origin:'CCJ',destination:'AUH',date:'29 Dec 2026',flight:'IndiGo 6E1436',travellers:'2 adults',name:'Rafi'});
  assert.ok(u.startsWith('https://wa.me/919846606758?text='));
  const text=decodeURIComponent(u.split('?text=')[1]);
  assert.match(text,/CCJ → AUH · 29 Dec 2026/);assert.match(text,/Request: GR1001/);assert.match(text,/Name: Rafi/);
});
