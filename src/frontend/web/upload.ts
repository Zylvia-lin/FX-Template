export interface BrowserFile {
  file:File;
  path:string;
}

export const selectedFiles = (files:FileList|null):BrowserFile[] => Array.from(files??[],file=>({
  file,path:file.webkitRelativePath||file.name,
}));

export async function droppedFiles(data:DataTransfer):Promise<BrowserFile[]> {
  const fallback = selectedFiles(data.files);
  const entries = Array.from(data.items,item=>item.webkitGetAsEntry()).filter(entry=>entry!==null);
  if (!entries.length) return fallback;
  const files:BrowserFile[] = [];
  async function visit(entry:FileSystemEntry,prefix:string) {
    const relative = prefix+entry.name;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve,reject)=>(entry as FileSystemFileEntry).file(resolve,reject));
      files.push({file,path:relative});
      return;
    }
    if (!entry.isDirectory || ['.git','.svn','node_modules'].includes(entry.name.toLowerCase())) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve,reject)=>reader.readEntries(resolve,reject));
      if (!batch.length) break;
      for (const child of batch) await visit(child,relative+'/');
    }
  }
  for (const entry of entries) await visit(entry,'');
  return files;
}
