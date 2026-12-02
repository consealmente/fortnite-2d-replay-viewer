'use strict';
// Experimental local diagnostic. No changes to production Surge thresholds.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..');
const CODES=[
 '529d928f779c4dad9defa8d292fdc7b7',
 '2254e461cccd4666a5893eedac272de3',
 '0a4c10931271416c80a7d982ca1d01e3',
 '9693ce8df4c24d479f647387c7d3c5fa',
 '6cbacd25043644c18942cba22291582e',
 '09d0373754434fa4a666db3ff54b659c',
 '9f8e11781ae34714a6bfbfccd2159246',
 '3a2cfd8bd5974a3caaebb7eb99a1e04e',
];
const FIELD='vendor/parser/src/Unreal.Core/ReplayReader.cs';
const OUT=path.join(ROOT,'data','surge-lab');
const isCode=x=>/^[a-f0-9]{32}$/i.test(x);
function replaceOne(s, needle, replacement) {
 if(s.split(needle).length!==2) throw Error('Parser source changed; expected exactly one '+needle.slice(0,80));
 return s.replace(needle,replacement);
}
function instrument(s) {
 if(s.includes('SURGE_PROBE_PATH')) throw Error('Source already instrumented; restore the original before running.');
 s=replaceOne(s,'    public virtual NetFieldExport? ReadNetFieldExport(FArchive archive)', 
`    private static bool SurgeCandidate(string? field, string? group = null)
    {
        var name = (field ?? "") + " " + (group ?? "");
        return System.Text.RegularExpressions.Regex.IsMatch(name,
            "surge|overpop|population|damage.*threshold|threshold.*damage",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    }
    private void SurgeProbe(object item)
    {
        var file = System.Environment.GetEnvironmentVariable("SURGE_PROBE_PATH");
        if (string.IsNullOrWhiteSpace(file)) return;
        System.IO.File.AppendAllText(file, System.Text.Json.JsonSerializer.Serialize(item) + System.Environment.NewLine);
    }
    public virtual NetFieldExport? ReadNetFieldExport(FArchive archive)`);
 s=replaceOne(s,'            return fieldExport;', 
`            if (SurgeCandidate(fieldExport.Name))
                SurgeProbe(new { kind = "schema", time = DemoFrameTimeSeconds, field = fieldExport.Name, handle = fieldExport.Handle });
            return fieldExport;`);
 s=replaceOne(s,'            if (export.Incompatible)\n            {\n                _logger?.LogDebug("Incompatible export',
`            if (export.Incompatible)
            {
                if (SurgeCandidate(export.Name, group.PathName) && !string.IsNullOrWhiteSpace(System.Environment.GetEnvironmentVariable("SURGE_PROBE_PATH")))
                {
                    var candidateBits = archive.ReadBits(numBits);
                    SurgeProbe(new { kind = "payload", time = DemoFrameTimeSeconds, channel = channelIndex, group = group.PathName, field = export.Name, bits = numBits, data = System.Convert.ToBase64String(candidateBits) });
                    continue;
                }
                _logger?.LogDebug("Incompatible export`);
 s=replaceOne(s,'                _cmdReader.FillBuffer(archive.ReadBits(numBits), (int)numBits);',
`                var propertyBits = archive.ReadBits(numBits);
                if (SurgeCandidate(export.Name, group.PathName) && !string.IsNullOrWhiteSpace(System.Environment.GetEnvironmentVariable("SURGE_PROBE_PATH")))
                    SurgeProbe(new { kind = "payload", time = DemoFrameTimeSeconds, channel = channelIndex, group = group.PathName, field = export.Name, bits = numBits, data = System.Convert.ToBase64String(propertyBits) });
                _cmdReader.FillBuffer(propertyBits, (int)numBits);`);
 return s;
}
// Accept only independently observed, decoded evidence, never the viewer's
// synthetic warning. Evidence is scoped to the exact build, playlist and phase.
// Explicit cap: decoded authoritative value. Active: cap < alive.
// Cleared because of population (not phase change or end of match): cap >= alive.
function learn(rows) {
 const groups=new Map();
 for(const e of rows) {
   if(!e || e.source!=='verified-replay-event' || !isCode(e.replay||'') ||
      typeof e.build!=='string' || !e.build.trim() ||
      typeof e.playlist!=='string' || !e.playlist.trim() ||
      !Number.isInteger(e.zone) || e.zone<1 || e.zone>40) continue;
   const k=JSON.stringify([e.build,e.playlist,e.zone]);
   let g=groups.get(k);
   if(!g) groups.set(k,g={build:e.build,playlist:e.playlist,zone:e.zone,min:1,max:null,evidence:new Set(),observations:0,explicit:new Set()});
   const valid=n=>Number.isInteger(n)&&n>=1&&n<=200;
   if(e.kind==='cap'&&valid(e.cap)) {
      g.min=Math.max(g.min,e.cap);g.max=Math.min(g.max??e.cap,e.cap);g.explicit.add(e.replay);
   } else if(e.kind==='active'&&valid(e.alive)) {
      g.max=Math.min(g.max??e.alive-1,e.alive-1);
   } else if(e.kind==='clear'&&e.reason==='population'&&valid(e.alive)) {
      g.min=Math.max(g.min,e.alive);
   } else continue;
   g.evidence.add(e.replay);g.observations++;
 }
 return [...groups.values()].filter(g=>g.observations).map(g=>{
   const conflict=g.max!==null&&g.min>g.max;
   const exact=!conflict&&g.max!==null&&g.min===g.max;
   const supported=exact&&g.evidence.size>=2;
   return {build:g.build,playlist:g.playlist,zone:g.zone,min:g.min,max:g.max,
     cap:supported?g.min:null,
     status:conflict?'conflicting':supported?'corroborated':exact?'single-replay candidate':'unresolved',
     directCapReplays:g.explicit.size,replays:[...g.evidence],observations:g.observations};
 });
}
function selfTest(){
 const base={source:'verified-replay-event',build:'test',playlist:'trios',zone:5};
 const a={...base,replay:CODES[0],kind:'active',alive:51};
 const b={...base,replay:CODES[1],kind:'clear',reason:'population',alive:50};
 assert.equal(learn([a,b])[0].cap,50);
 assert.equal(learn([a,{...b,replay:CODES[0]}])[0].cap,null);
 assert.equal(learn([a,{...b,source:'viewer-estimate'}])[0].cap,null);
 assert.equal(learn([a,{...b,alive:52}])[0].status,'conflicting');
 assert.equal(learn([a,{...b,playlist:'duos'}]).every(g=>g.cap===null),true);
 assert.equal(CODES.every(isCode),true);
 console.log('Surge evidence learner self-tests passed.');
}
function runDotnet(args, env=process.env){
 const p=spawnSync('dotnet',args,{cwd:ROOT,env,stdio:'inherit'});
 if(p.error) throw p.error;
 if(p.status!==0) throw Error('dotnet exited '+p.status);
}
async function probe(codes){
 if(!codes.every(isCode)) throw Error('Every replay code must be 32 hexadecimal characters.');
 fs.mkdirSync(OUT,{recursive:true});
 const file=path.join(ROOT,FIELD);
 const original=fs.readFileSync(file,'utf8');
 const patched=instrument(original);
 const backup=file+'.surge-lab-backup';
 fs.writeFileSync(backup,original,{flag:'wx'});
 fs.writeFileSync(file,patched);
 const summary=[];
 try{
   runDotnet(['build','bridge/bridge.csproj','-c','Release']);
   const {downloadReplay}=require('../src/downloader');
   for(const code of [...new Set(codes)]){
     const log=path.join(OUT,code+'.jsonl'), model=path.join(OUT,code+'.model.json');
     fs.writeFileSync(log,'');
     try{
       const replay=await downloadReplay(code);
       runDotnet(['run','--project','bridge/bridge.csproj','-c','Release','--no-build','--',replay,model],
         {...process.env,SURGE_PROBE_PATH:log});
       const rows=fs.readFileSync(log,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
       summary.push({code,status:'parsed',schema:rows.filter(x=>x.kind==='schema').length,
          payloads:rows.filter(x=>x.kind==='payload').length,
          candidateFields:[...new Set(rows.map(x=>(x.group||'')+' '+x.field))]});
     }catch(e){summary.push({code,status:'failed',error:String(e.message||e)});}
     fs.writeFileSync(path.join(OUT,'summary.json'),JSON.stringify(summary,null,2));
   }
 }finally{
   fs.writeFileSync(file,original);
   fs.unlinkSync(backup);
 }
 console.log(JSON.stringify(summary,null,2));
 console.log('Raw fields are candidates only. No threshold is learned until the independent events are decoded and validated.');
}
async function main(){
 const [cmd,...args]=process.argv.slice(2);
 if(cmd==='selftest') return selfTest();
 if(cmd==='learn'){
   const rows=JSON.parse(fs.readFileSync(args[0],'utf8'));
   if(!Array.isArray(rows)) throw Error('Expected an array of verified event observations.');
   const result=learn(rows);
   fs.mkdirSync(OUT,{recursive:true});
   fs.writeFileSync(path.join(OUT,'learned-thresholds.json'),JSON.stringify(result,null,2));
   console.log(JSON.stringify(result,null,2));return;
 }
 if(cmd==='probe') return probe(args.length?args:CODES);
 throw Error('Use: node scripts/surge-lab.cjs selftest | probe [codes...] | learn observations.json');
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={learn,instrument,CODES};
