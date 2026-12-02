export type FileKind = 'houdini' | 'nuke' | 'cache' | 'image' | 'texture' | 'hda' | 'movie' | 'other';
export type ArchiveName = `${string}.zip`;

export interface SourceFile {
  path: string;
  sourcePath: string;
  archivePath: string;
  customDirectory?: string;
  archiveZip?: ArchiveName;
  renderFrame?: 'sample' | 'other';
  bytes: number;
  modified: number;
  kind: FileKind;
  keep: boolean;
  reason: string;
}

export interface Sequence {
  path: string;
  first: number;
  last: number;
  count: number;
  missing: number;
}

export interface ImportRow {
  label: string;
  archiveLabel: string;
  paths: string[];
  bytes: number;
  reason: string;
}

export interface Plan {
  id: string;
  root: string;
  sources: string[];
  scanRoots: string[];
  title: string;
  preview?: string;
  files: SourceFile[];
  sequences: Sequence[];
  rows: ImportRow[];
}

export interface Settings {
  root: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  backupDirectory: string;
  backupTime: string;
  backupRetention: number;
}

export interface Template {
  id: string;
  version: string;
  title: string;
  tags: string[];
  preview: string;
  files: number;
  bytes: number;
  publishedAt: string;
}

interface ArchivedFile {
  path: string;
  sourcePath?: string;
  bytes: number;
  sha256: string;
  kind: FileKind;
}

export interface TemplateDetail extends Template {
  description: string;
  manifest: Array<ArchivedFile & {entries?: ArchivedFile[]}>;
  sequences: Sequence[];
}

export interface PublishInput {
  id: string;
  title: string;
  tags: string[];
  preview: string;
  paths: string[];
  archives?: ArchiveName[];
  selection?: ImportSelection;
}

export interface ImportSelection {
  sequence: 'all' | 'sample';
  abc: boolean;
}

export function managedImportFile(file: Pick<SourceFile,'path'|'renderFrame'>, selection: ImportSelection) {
  if (/\.abc$/iu.test(file.path)) return selection.abc;
  if (file.renderFrame) return selection.sequence==='all' || file.renderFrame==='sample';
  return undefined;
}

export interface BackupResult {
  file: string;
  bytes: number;
  sha256: string;
}

export interface RestoreResult {
  imported: number;
  skipped: number;
  unavailable: number;
}

export interface ArchiveProgress {
  id: string;
  stage: 'copy' | 'register';
  completed: number;
  total: number;
  bytesCopied: number;
  totalBytes: number;
  elapsedMs: number;
  currentFile?: {path: string; bytesCopied: number; totalBytes: number};
}

export type DesktopProgress = ArchiveProgress;

export interface CatalogFilters {
  mode: 'all' | 'any';
  tags: string[];
}

export interface UserAccount {
  username: string;
  role: 'admin' | 'viewer';
  enabled: boolean;
  mustChangePassword?: boolean;
}

export interface UserInput extends Omit<UserAccount,'mustChangePassword'> {
  password?: string;
}

export interface HoudiniInstallation {
  version: string;
  label: string;
  executable: string;
}

export interface DesktopBridge {
  request(route:string,method:string,body?:unknown):Promise<unknown>;
  address():Promise<string>;
  setAddress(url:string):Promise<void>;
  checkUpdate(address?:string):Promise<{current:string;latest?:string;installing?:boolean}>;
  loadCatalogFilters():Promise<CatalogFilters>;
  saveCatalogFilters(filters:CatalogFilters):Promise<void>;
  pickDirectories():Promise<string[]>;
  pickSource():Promise<string[]>;
  inspect(paths:string[],previousPlanId?:string):Promise<Plan>;
  discardDraft(id:string):Promise<void>;
  publishDraft(input:PublishInput):Promise<Template>;
  export(id:string,mode:'slim'|'full',title:string):Promise<string|undefined>;
  houdiniVersions():Promise<HoudiniInstallation[]>;
  openTemplateHoudini(id:string,version:string,relativePath:string,executable:string):Promise<string>;
  openTemplateDirectory(id:string,version:string):Promise<string>;
  pathsForDrop(files:File[]):string[];
}

export interface FrontendApi {
  status(): Promise<{configured:boolean}>;
  session():Promise<{user:UserAccount|null}>;
  login(username:string,password:string):Promise<{user:UserAccount}>;
  changePassword(password:string,currentPassword?:string):Promise<void>;
  logout():Promise<void>;
  users():Promise<UserAccount[]>;
  writeUser(input:UserInput,create:boolean):Promise<UserAccount>;
  deleteUser(username:string):Promise<void>;
  loadCatalogFilters(): Promise<CatalogFilters>;
  saveCatalogFilters(filters: CatalogFilters): Promise<void>;
  discardPlan(id:string):Promise<void>;
  list(input: {search: string; tags: string[]; mode: 'all' | 'any'; trashed?: boolean; page?: number}): Promise<{items: Template[]; tags: string[]; hasNext: boolean}>;
  detail(id: string): Promise<TemplateDetail>;
  updateTitle(id: string, title: string): Promise<void>;
  updateTags(id: string, tags: string[]): Promise<void>;
  updateDescription(id: string, description: string): Promise<void>;
  trash(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  backup(): Promise<BackupResult>;
  export(id: string, mode: 'slim' | 'full', title:string): Promise<string | undefined>;
  progress(id:string):Promise<{progress:DesktopProgress|null}>;
}
