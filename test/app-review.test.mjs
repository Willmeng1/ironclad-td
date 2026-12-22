import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { Socket } from "node:net";
import { runInNewContext } from "node:vm";
import { provisionReviewAccount } from "../scripts/review-account.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");

test("App Review setup, permanent deletion, revocation and re-registration", async t => {
  const dir = mkdtempSync(join(tmpdir(), "ironclad-review-"));
  const file = join(dir, "users.json");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.IRONCLAD_ACCOUNT_FILE = file;
  process.env.DATABASE_URL = "";
  // Dispatch actual HTTP requests through Express with no external network or listening port.
  const listen = t.mock.method(http.Server.prototype, "listen", function () { return this; });
  const { server } = await import("../server.js");
  listen.mock.restore();
  function call(url, body, token) {
    return new Promise((resolve,reject) => {
      const socket = new Socket();
      const req = new http.IncomingMessage(socket);
      req.method = body ? "POST" : "GET";
      req.url = url;
      req.headers = {host:"localhost"};
      if (token) req.headers.authorization = "Bearer " + token;
      if (body) {
        const raw = Buffer.from(JSON.stringify(body));
        req.headers["content-length"] = String(raw.length);
        req.headers["content-type"] = "application/json";
        req.push(raw);
      }
      req.push(null);
      const res = new http.ServerResponse(req);
      let text = "";
      res.write = chunk => { text += chunk; return true; };
      res.end = chunk => {
        if (chunk) text += chunk;
        resolve({ status:res.statusCode, text, json:() => JSON.parse(text) });
        socket.destroy();
      };
      res.on("error",reject);
      server.emit("request",req,res);
    });
  }
  const policy = await call("/privacy");
  assert.equal(policy.status,200);
  assert.equal(policy.text,read("privacy.html"));
  assert.equal((await call("/privacy.html")).text,policy.text);
  assert.equal((await call("/")).status,200);
  const auth = (route,body,token) => call("/api/auth/"+route,body,token);
  let credentials;
  await provisionReviewAccount(async (...args) => {
    const result = await auth(...args);
    assert.equal(result.status,200);
    return result.json();
  }, value => { credentials = value; });
  const player = (await auth("login",credentials)).json();
  assert.equal(player.saveData.clearedStages.length,14);
  assert.equal(player.saveData.unlocked.length,10);
  assert.deepEqual(player.saveData.abilities ?? [],[]);
  const abilitySave = {revision:player.saveData.revision,operation:randomUUID(),
    saveData:{...player.saveData,abilities:[9,11,13],orders:[13,9]}};
  assert.equal((await auth("save",abilitySave,player.token)).status,200);
  const otherSession = (await auth("login",credentials)).json();
  assert.deepEqual(otherSession.saveData.abilities,[9,11,13]);
  assert.deepEqual(otherSession.saveData.orders,[13,9]);
  const otherAccount = (await auth("signup",{username:"AnotherPlayer",password:randomUUID()})).json();
  assert.equal((await auth("delete",credentials)).status,401);
  assert.equal((await auth("delete",{password:"wrong"},otherSession.token)).status,403);
  assert.equal((await auth("me",null,player.token)).status,200);
  const result = await auth("delete",{...credentials,username:"AnotherPlayer"},player.token);
  assert.equal(result.json().deleted,true);
  for (const token of [player.token,otherSession.token]) {
    assert.equal((await auth("me",null,token)).status,401);
    assert.equal((await auth("heartbeat",{},token)).status,401);
    assert.equal((await auth("save",{},token)).status,401);
  }
  assert.equal((await auth("me",null,otherAccount.token)).status,200);
  assert.equal((await auth("login",credentials)).status,401);
  for (const path of [file,file+".bak"]) {
    const contents = readFileSync(path,"utf8");
    assert(!contents.includes(credentials.username.toLowerCase()));
    assert(!contents.includes(player.profileId));
    assert(contents.includes("AnotherPlayer"));
  }
  const fresh = (await auth("signup",credentials)).json();
  assert.notEqual(fresh.profileId,player.profileId);
  assert.equal(fresh.saveData.gems,0);
  assert.deepEqual(fresh.saveData.abilities,[]);
  assert.deepEqual(fresh.saveData.orders,[]);
  assert.equal((await auth("delete",credentials,otherSession.token)).status,401);
});

test("guest, cancellation, password failure and local account cleanup", async () => {
  const js = read("game.js");
  const controls = js.slice(js.indexOf("const ui = id =>"), js.indexOf("const squadColors ="));
  const elements = new Map();
  function el(id) {
    if (!elements.has(id)) elements.set(id,{
      showModal(){ this.open = true; }, close(){ this.open=false; this.onclose?.(); },
      addEventListener(name,fn){ this["on"+name]=fn; }, focus(){},
    });
    return elements.get(id);
  }
  const keys = new Map(["td-outbox-id:mine","td-outbox-id:mine:backup:123","td-tutorial:id-mine",
    "td-checkpoint:id-mine","hardline-td-save","td-outbox-id:other","ironclad-td-guest-save",
    "td-checkpoint:guest"].map(key=>[key,"value"]));
  keys.set("ironclad-td-user","Pilot");
  let calls=0, loggedOut=false;
  const state={isGuest:true,account:"Pilot",profileId:"mine",authToken:"token",unlocked:new Set(),clearedStages:new Set()};
  runInNewContext(controls,{
    document:{getElementById:el,querySelectorAll:()=>[]},state,cloud:{key:"td-outbox-id:mine"},
    localStorage:{get length(){return keys.size;},key:i=>[...keys.keys()][i],getItem:k=>keys.get(k),removeItem:k=>keys.delete(k)},
    authHeaders:()=>({}), accountSaveTimer:null, accountHeartbeatTimer:null, clearInterval,clearTimeout,
    els:{authUsername:{}}, STARTER_TOWER_IDS:[],applySaveData(){},logout(){loggedOut=true;},
    async accountRequest(path,options){
      assert.equal(path,"/api/auth/delete");
      const ok = JSON.parse(options.body).password==="right";
      calls++;
      return {ok,json:async()=>ok?{deleted:true}:{error:"Incorrect password"}};
    },
  });
  const submit=()=>el("deleteForm").onsubmit({preventDefault(){}});
  el("deleteAccount").onclick();
  assert(!el("deleteDialog").open);
  state.isGuest=false;
  el("deleteAccount").onclick();
  assert(el("confirmDelete").disabled);
  el("continueDelete").onclick();
  el("deletePassword").value="right";
  el("cancelDelete").onclick();
  assert.equal(el("deletePassword").value,"");
  assert.equal(calls,0);
  el("deleteAccount").onclick();
  el("continueDelete").onclick();
  el("deletePassword").value="wrong";
  await submit();
  assert.equal(el("deleteStatus").textContent,"Incorrect password");
  assert(!loggedOut && keys.has("td-checkpoint:id-mine"));
  el("deletePassword").value="right";
  await Promise.all([submit(),submit()]);
  assert.equal(calls,2);
  assert(loggedOut && !el("deleteDialog").open);
  assert.deepEqual([...keys.keys()],["td-outbox-id:other","ironclad-td-guest-save","td-checkpoint:guest","ironclad-td-user"]);
});

test("policy is accessible at login, signup and Settings and includes the approved contact",()=>{
  assert.equal(read("index.html").match(/href="\.\/privacy.html" data-policy/g)?.length,3);
  assert(read("privacy.html").includes("mailto:mengbot.xp@gmail.com"));
  assert(read("scripts/build-ios-web.mjs").includes('"privacy.html"'));
});

test("PostgreSQL deletion and in-flight saves are scoped to an account generation", async () => {
  const {createAccountStore} = await import("../account-store.js");
  const calls = [];
  const db = await createAccountStore("postgresql://localhost/test", () => ({
    on() {},
    async query(sql, args) {
      if (args) calls.push({sql, args});
      if (sql.includes("SELECT credential")) return { rows:[{credential:{salt:"new"},save_data:{revision:0}}] };
      return {rows:[],rowCount:0};
    }
  }));
  assert.equal(await db.deleteAccount("pilot","old"),false);
  assert.deepEqual(calls[0].args,["pilot","old"]);
  assert.match(calls[0].sql,/DELETE FROM ironclad_private.accounts WHERE username_key = \$1 AND credential->>'salt' = \$2/);
  assert.equal(await db.save("pilot",{gems:8},0,"op","old"),null);
  assert.equal(calls[1].args[4],"old");
  assert.match(calls[1].sql,/credential->>'salt' = \$5/);
});
