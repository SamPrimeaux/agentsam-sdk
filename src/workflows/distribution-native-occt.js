// Source-matched OCCT prerequisite for release verification; never use a
// previously installed operator executable or install native system packages.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const prefixKeys = ['AGENTSAM_OCCT_PREFIX','AGENTSAM_OCCT_LIBDIR','AGENTSAM_BOOST_INCLUDE_DIR','AGENTSAM_OCCT_TBB_PREFIX','AGENTSAM_OCCT_FREETYPE_PREFIX'];
export function nativeOcctToolchainEnv(env,{validate=true}={}) {
  const result = {};
  for (const key of prefixKeys) {
    if (!env[key]) continue;
    if (validate && !path.isAbsolute(env[key])) throw Error('invalid_native_toolchain_path:'+key);
    result[key] = env[key];
  }
  return result;
}
export function distributionOcctBinary(state) {
  return path.join(state,'native-occt',process.platform==='win32'?'agentsam-occt.exe':'agentsam-occt');
}

export function prepareDistributionOcct({root,state,artifacts,env=process.env}) {
  const config = nativeOcctToolchainEnv(env);
  function command(bin,args,{capture=false}={}) {
    console.log('> '+bin+' '+args.join(' '));
    const result = spawnSync(bin,args,{cwd:root,env,encoding:'utf8',stdio:capture?'pipe':'inherit',maxBuffer:8*1024*1024});
    if (result.error || result.status!==0) throw Error('native_occt_prerequisite_failed:'+bin+':'+(result.error?.code||result.status));
    return result.stdout?.trim();
  }
  if (!config.AGENTSAM_OCCT_PREFIX && process.platform==='darwin') config.AGENTSAM_OCCT_PREFIX=command('brew',['--prefix','opencascade'],{capture:true});
  if (!config.AGENTSAM_BOOST_INCLUDE_DIR && process.platform==='darwin') config.AGENTSAM_BOOST_INCLUDE_DIR=path.join(command('brew',['--prefix','boost'],{capture:true}),'include');
  if (!config.AGENTSAM_OCCT_PREFIX && process.platform==='linux' && fs.existsSync('/usr/include/opencascade/BRepPrimAPI_MakeBox.hxx')) config.AGENTSAM_OCCT_PREFIX='/usr';
  if (!config.AGENTSAM_OCCT_PREFIX) throw Error('native_occt_development_prefix_required');
  if (process.platform==='linux' && config.AGENTSAM_OCCT_PREFIX==='/usr' && !config.AGENTSAM_OCCT_LIBDIR) {
    const result=spawnSync('dpkg-architecture',['-qDEB_HOST_MULTIARCH'],{env,encoding:'utf8'});
    if(result.status===0&&/^[a-z0-9_-]+$/.test(result.stdout.trim())) config.AGENTSAM_OCCT_LIBDIR=path.join('/usr/lib',result.stdout.trim());
  }
  const binary=distributionOcctBinary(state),build=path.dirname(binary);
  command('cmake',['-S',path.join(root,'packages/agentsam-occt/native'),'-B',build,'-DCMAKE_BUILD_TYPE=Release',...Object.entries(config).map(([key,value])=>'-D'+key+'='+value)]);
  command('cmake',['--build',build,'--config','Release','--parallel','2']);
  const doctorOutput=command(binary,['--doctor'],{capture:true});
  const resultLine=doctorOutput.split(/\r?\n/).find(line=>line.startsWith('AGENTSAM_RESULT='));
  const doctor=JSON.parse(resultLine?.slice('AGENTSAM_RESULT='.length)||'null');
  if(doctor?.ok!==true||doctor.engine!=='occt'||!doctor.version||!Array.isArray(doctor.capabilities)||!doctor.capabilities.includes('engine.session.v1'))throw Error('native_occt_doctor_failed');
  console.log(doctorOutput);
  const bytes=fs.readFileSync(binary);
  const out=path.join(artifacts,'native-occt');fs.mkdirSync(out,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(out,'build-evidence.json'),JSON.stringify({source:'packages/agentsam-occt/native',binary_sha256:createHash('sha256').update(bytes).digest('hex'),byte_size:bytes.length,doctor},null,2)+'\n',{mode:0o600});
  return binary;
}
