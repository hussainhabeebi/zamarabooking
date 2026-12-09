const test=require('node:test'),assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs'),Module=require('node:module'),path=require('node:path');
const load=(rel)=>{const file=path.resolve(__dirname,rel),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,file);return m.exports;};
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,file);   // fare-options imports ./baggage
const {fareLabel}=load('../app/lib/fare-options.ts');
test('Akbar special fares show only "Spcl", never the supplier name',()=>{
  assert.equal(fareLabel('AKB-SPCL'),'Spcl');
  assert.equal(fareLabel('akb_spcl'),'Spcl');
  assert.equal(fareLabel('AKB-SALE'),'Sale');
});
test('other fare labels unchanged',()=>{
  assert.equal(fareLabel(undefined),'Standard');
  assert.equal(fareLabel('SME'),'SME');
  assert.equal(fareLabel('TJ_FLEX'),'Flexi');
  assert.equal(fareLabel('SPECIAL_RETURN'),'Special Return');
  assert.equal(fareLabel('CORP_CONNECT'),'Corp Connect');
});
