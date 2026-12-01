export interface DesktopUpdate {
  version:string;
  bytes:number;
  sha256:string;
}

const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

export function validUpdate(value:unknown):value is DesktopUpdate {
  if (!value || typeof value!=='object') return false;
  const {version,bytes,sha256} = value as Partial<DesktopUpdate>;
  return typeof version==='string' && versionPattern.test(version) &&
    typeof bytes==='number' && Number.isSafeInteger(bytes) && bytes>0 && bytes<=1024**3 &&
    typeof sha256==='string' && /^[a-f0-9]{64}$/.test(sha256);
}

export function isNewerVersion(candidate:string,current:string) {
  if (!versionPattern.test(candidate) || !versionPattern.test(current)) return false;
  const newer = candidate.split('.').map(Number);
  const installed = current.split('.').map(Number);
  const firstDifference = newer.findIndex((value,index)=>value!==installed[index]);
  return firstDifference>=0 && newer[firstDifference]>installed[firstDifference];
}

export const installerName = (version:string) => `VFX-Template-Library-${version}-Setup.exe`;
