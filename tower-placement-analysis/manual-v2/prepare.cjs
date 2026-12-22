const sharp = require('/Users/will/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/sharp');
const path = require('node:path');
(async()=>{
 for(let i=1;i<=15;i++){
  const name=`stage-${String(i).padStart(2,'0')}`;
  await sharp(path.join(__dirname,'../../assets/stage-maps-v3',name+'.webp')).resize(1000,650).png().toFile(path.join(__dirname,name+'-source.png'));
 }
})();
