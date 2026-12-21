import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";

const review=readFileSync(new URL("../../.github/workflows/direct-fixed-approval.yml",import.meta.url),"utf8").replaceAll("\r\n","\n");
const script=review.split("        run: |\n")[1]?.split("\n      - uses:")[0].replace(/^          /gm,"");
const good={GITHUB_REPOSITORY_ID:"1136941328",GITHUB_REF:"refs/heads/main",GITHUB_EVENT_NAME:"workflow_dispatch",
  GITHUB_ACTOR_ID:"246740147",GITHUB_RUN_ATTEMPT:"1",GITHUB_SHA:"a".repeat(40),REQUESTED:"a".repeat(40),
  PREVIOUS:"606faa61ca99d5a2171417a50895cc7d374a5b1dec8a4bf01a54100627b7f5d3",
  MANIFEST:"b080dc956872661d1ecea7ddfa9e6c29de6e9277a4f4390eb3203ec150b419b7"};
const execute=delta=>execFileSync(process.execPath,["--input-type=module","-e",script],{
  env:{...good,...delta},encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim().replaceAll("\r\n","\n");

test("fixed review emits only the approved Windows files",()=>{
  assert.equal(execute({}),`61b6e3472b4f844141ddc67f92592dbd6e8a8a486d6113692a7b76f11578ccbb  WonRemote-Agent-Setup.exe
8994bf3e4c29dc9e2b3f510e24a8eb088b15fa6b52e9c46602d2d9abc0e258e8  WonRemote-Agent-Update.exe
4ca1452df2e5cadf7e77c77cfac69ccf081e57869526e392b70f63958ec35916  WonRemote-Viewer-Setup.exe
b080dc956872661d1ecea7ddfa9e6c29de6e9277a4f4390eb3203ec150b419b7  wonremote-update-manifest.json`);
});
test("unrelated, changed or repeated requests cannot enter protected review",()=>{
  for(const field of Object.keys(good)) assert.throws(()=>execute({[field]:field==="GITHUB_RUN_ATTEMPT"?"2":"other"}));
  assert.match(review,/needs: identify\s+runs-on: ubuntu-latest\s+environment: wonremote-agent-publication/);
  assert.match(review,/^permissions: \{\}$/m);
  assert.doesNotMatch(review,/\bsecrets\.|contents: write|pull_request:|push:/);
});
