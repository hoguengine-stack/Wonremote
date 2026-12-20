import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";

const review=readFileSync(new URL("../../.github/workflows/approve-stable-127.yml",import.meta.url),"utf8").replaceAll("\r\n","\n");
const script=review.split("        run: |\n")[1]?.split("\n      - uses:")[0].replace(/^          /gm,"");
const good={GITHUB_REPOSITORY_ID:"1136941328",GITHUB_REF:"refs/heads/main",GITHUB_EVENT_NAME:"workflow_dispatch",
  GITHUB_ACTOR_ID:"246740147",GITHUB_RUN_ATTEMPT:"1",GITHUB_SHA:"a".repeat(40),REQUESTED:"a".repeat(40),
  PREVIOUS:"336e60850dd7239df5fa6631b7f52d30b17b5d8bd46fbb9e3b15b203ba8f0ba9",
  MANIFEST:"606faa61ca99d5a2171417a50895cc7d374a5b1dec8a4bf01a54100627b7f5d3"};
const execute=delta=>execFileSync(process.execPath,["--input-type=module","-e",script],{
  env:{...good,...delta},encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim().replaceAll("\r\n","\n");

test("stable review emits only the approved Windows files",()=>{
  assert.equal(execute({}),`6845290335140f49de28b4cdb69865208488d35726b065125482d0f6b885af88  WonRemote-Agent-Setup.exe
884f23f954c2479e42889461933ac52e5ab3f02bb24c9715296b156b7c75e3ee  WonRemote-Agent-Update.exe
2bfbcadb944eca7b5393d5a70214ba34cb0fb36ab7315bd89d74d7cd513b57e0  WonRemote-Viewer-Setup.exe
606faa61ca99d5a2171417a50895cc7d374a5b1dec8a4bf01a54100627b7f5d3  wonremote-update-manifest.json`);
});
test("unrelated, changed or repeated requests cannot enter protected review",()=>{
  for(const field of Object.keys(good)) assert.throws(()=>execute({[field]:field==="GITHUB_RUN_ATTEMPT"?"2":"other"}));
  assert.match(review,/needs: identify\s+runs-on: ubuntu-latest\s+environment: wonremote-agent-publication/);
  assert.match(review,/^permissions: \{\}$/m);
  assert.doesNotMatch(review,/\bsecrets\.|contents: write|pull_request:|push:/);
});
