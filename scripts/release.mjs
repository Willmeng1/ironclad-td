// Run in the source tree. Bundles only public media and files required by the
// web service. No account storage, credentials, build caches or iOS project.
import {execFileSync} from "node:child_process";
import {readFileSync,renameSync,rmSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {runtimeMedia} from "./runtime-assets.mjs";
const root=fileURLToPath(new URL("../",import.meta.url));
process.chdir(root);
const pages=["index.html","game.js","simulation-rules.js","stage-maps-v3.js","styles.css","mobile-layout.css","privacy.html"];
if(process.argv[2]==="bundle"){
  const files=[...pages,"package.json","package-lock.json","account-store.js","server.js","room-engine.js",
    "server-simulation.js","simulation-data.json",...runtimeMedia(root)];
  const out="Ironclad-TD-render.zip", temp="render-"+process.pid+".zip";
  try{
    execFileSync("zip",["-qX",temp,...files]);
    execFileSync("unzip",["-tq",temp]);
    renameSync(temp,out);
  }finally{rmSync(temp,{force:true});}
  console.log(out+" verified, "+files.length+" files.");
}else{
  const local=process.argv[2]==="local";
  const url=local?"http://127.0.0.1:"+Number(process.env.PORT||3000):"https://ironclad-td.onrender.com";
  let failed=false;
  for(const name of pages){
    const path=name==="index.html"?"/":name==="privacy.html"?"/privacy":"/"+name;
    try{
      const response=await fetch(url+path,{redirect:"error",signal:AbortSignal.timeout(90000)});
      if(!response.ok)throw Error("HTTP "+response.status);
      if(!readFileSync(name).equals(Buffer.from(await response.arrayBuffer())))throw Error("differs from local "+name);
      if(path==="/privacy" && !local && response.headers.get("X-Ironclad-Accounts")!=="persistent")
        throw Error("production database not confirmed");
      console.log("OK",path);
    }catch(error){
      console.error("FAIL",path,error.message);
      failed=true;
      if(error.cause?.code==="ENOTFOUND")break;
    }
  }
  if(failed)process.exitCode=1;
  else console.log(local?"Local files match. Production and sign-in still need verification.":"Web client, policy and database header verified. Check reviewer login separately.");
}
