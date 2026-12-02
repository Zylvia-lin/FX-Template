import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopBridge } from '../../shared/contracts';

const bridge:DesktopBridge = {
  request: (route,method,body) => ipcRenderer.invoke('request',route,method,body),
  address: () => ipcRenderer.invoke('address'),
  setAddress: url => ipcRenderer.invoke('set-address',url),
  checkUpdate: address => ipcRenderer.invoke('check-update',address),
  loadCatalogFilters: () => ipcRenderer.invoke('catalog-filters-load'),
  saveCatalogFilters: filters => ipcRenderer.invoke('catalog-filters-save',filters),
  pickDirectories: () => ipcRenderer.invoke('pick-directories'),
  pickSource: () => ipcRenderer.invoke('pick-source'),
  inspect: (paths,previousPlanId) => ipcRenderer.invoke('inspect',paths,previousPlanId),
  discardDraft: id => ipcRenderer.invoke('discard-draft',id),
  publishDraft: input => ipcRenderer.invoke('publish-draft',input),
  export: (id,mode,title) => ipcRenderer.invoke('export',id,mode,title),
  houdiniVersions: () => ipcRenderer.invoke('houdini-versions'),
  openTemplateHoudini: (id,version,relativePath,executable) => ipcRenderer.invoke('open-template-houdini',id,version,relativePath,executable),
  openTemplateDirectory: (id,version) => ipcRenderer.invoke('open-template-directory',id,version),
  pathsForDrop: files => files.map(file=>webUtils.getPathForFile(file)).filter(Boolean),
};

contextBridge.exposeInMainWorld('vfx',bridge);
