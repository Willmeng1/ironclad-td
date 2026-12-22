// Keep authoring references, prompts and build scripts out of both releases.
import {readdirSync} from "node:fs";
import {join} from "node:path";
export function runtimeMedia(root,dir="assets"){
  return readdirSync(join(root,dir),{withFileTypes:true}).flatMap(entry=>{
    if(entry.name.startsWith(".") || entry.name==="sources")return [];
    const path=join(dir,entry.name);
    if(entry.isDirectory())return runtimeMedia(root,path);
    if(/\.(txt|json|cjs)$/i.test(path))return [];
    if(entry.isFile() && /\.(webp|png|jpg|jpeg|gif|svg|mp3|wav|ogg|m4a|woff2?)$/i.test(path))return [path];
    throw Error("Check asset before publishing "+path);
  });
}
