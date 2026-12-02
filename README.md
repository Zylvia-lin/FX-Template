# 特效模板库

在 Windows 上归档 Houdini / Nuke 工程、查询模板、预览 MOV 并导出模板包。桌面客户端和 Web 端连接同一个后端服务，共用 PostgreSQL 和素材库，并支持与 [OmniDCC](https://github.com/Zylvia-lin/OmniDCC.git) 只读联动。

本项目基于 [GNU General Public License v3.0](LICENSE) 开源协议发布。

## 下载

前往 [GitHub Releases](https://github.com/Zylvia-lin/FX-Template/releases/latest) 下载最新的 Windows x64 发行文件：

| 文件 | 用途 |
|---|---|
| `VFX-Template-Library-<version>-Setup.exe` | 桌面客户端安装程序 |
| `VFX-Template-Server-<version>-win-x64.zip` | 后端程序、Web 页面、服务安装脚本及已配好的 `updates` 目录；解压后部署 |
| `desktop-update.json` | 与客户端安装包配套的更新清单，无需手写 |
| `SHA256SUMS.txt` | 发行文件的 SHA-256 校验值 |

## 项目目录

| 目录 | 内容 |
|---|---|
| `src/backend` | Fastify API、用户权限、素材扫描与归档、PostgreSQL、备份和 Windows 服务进程 |
| `src/frontend/desktop` | Electron 桌面入口、后端连接、本机 Houdini 探测与文件对话框 |
| `src/frontend/web` | Web 页面及桌面端复用的 React 界面 |
| `src/shared` | 两端共用的 API 类型、录入选择与工程打开规则 |

## 发布

开发机使用 Windows x64、Node.js 24、Windows .NET Framework 4.x 和 Inno Setup 6。

```powershell
npm.cmd ci
npm.cmd run release:server
npm.cmd run release:win
```

后端发行文件在 `release/server/`。部署时将整个目录复制到服务主机。目录内包含独立的 `VfxTemplateServer.exe`、Windows 服务启动程序 `VfxTemplateService.exe`、Web 静态资源和部署脚本。运行后端的主机无需安装 Node.js。桌面安装包在 `release/`，可通过 `VFX_ISCC` 指定 Inno Setup 编译器。

## 后端配置和 Windows 服务

1. 在服务主机准备正式素材库目录。在后端 EXE 同级将 `server.example.json` 复制为 `server.json`。配置中使用服务主机可访问的绝对路径，JSON 中反斜杠写为 `\\`。
2. 安装或准备 PostgreSQL。可提前创建专用数据库并将其授权给应用账号。缺少数据库时，有建库权限的应用账号可在素材库目录为空的情况下自动初始化。升级已有项目时填写原库名和原素材库目录。
3. 对需要密码的数据库，使用 Windows PowerShell 运行 `Set-VfxDatabasePassword.ps1`。脚本交互读取密码，以 Windows DPAPI 按当前机器加密，`passwordFile` 可相对于配置文件填写。只授予管理员和实际服务账号读取此文件的权限。
4. 从管理员 PowerShell 注册并启动 Windows 服务。默认运行账号是 `NT AUTHORITY\LocalService`。为该账号授予配置文件的读取权限，以及素材库、备份目录和服务端程序目录下 `logs` 的读写权限。可提前创建 `logs` 并单独授权。服务还会在配置目录生成供 [OmniDCC](https://github.com/Zylvia-lin/OmniDCC.git) 使用的连接文件 `fx-agent-catalog.json`。素材库使用 NAS 时，可通过安装脚本的 `-Credential` 指定已获共享目录权限的 Windows 服务账号，并配置 UNC 路径。
5. 在服务主机访问 `http://127.0.0.1:8787`，使用 `admin / admin` 首次登录。系统要求改为至少 6 个字符的新密码并重新登录。初始密码只能在服务主机通过回环地址使用。尚无应用用户的数据库会创建默认账号。

```powershell
$config = Join-Path $PWD 'server.json'
.\Set-VfxDatabasePassword.ps1 -Path (Join-Path $PWD 'database.dpapi')
.\Install-VfxService.ps1
Start-Service VfxTemplateLibrary
```

也可以在同一目录右键以管理员身份运行 `Install-VfxService.bat`，按同级配置注册并启动服务。首次安装脚本会为服务账号授权日志、素材库及备份目录的读写权限，以及配置和加密密码文件的读取权限。

| 配置项 | 说明 |
|---|---|
| `libraryRoot` | 后端归档目录。升级沿用原目录。换盘使用下文的迁移命令。 |
| `desktopUpdateDirectory` | 可选。默认读取服务端 EXE 旁的 `updates` 文件夹；填写时必须为素材库之外的绝对目录。服务账号需要读取权限。 |
| `database` | PostgreSQL 主机、端口、库名、应用账号及加密密码文件。 |
| `backup` | 可选。目录、主机本地时间（`HH:mm`）和保留份数。备份包含数据库，需要另行备份实际素材。 |
| `pgBin` | 可选。PostgreSQL 的 `pg_dump`、`pg_restore` 工具目录。 |
| `listen` | 默认使用 `127.0.0.1:8787`。可信局域网可设置 `host` 为 `0.0.0.0` 并通过 HTTP 访问。使用 HTTPS 时，配置 `tls.cert` 和 `tls.key`（PEM 文件，可相对于配置文件填写）。 |

桌面端首次启动时填写后端地址，Web 端直接访问同一个地址。可信局域网可使用 `http://服务端局域网IP:8787`。将 HTTPS 选项 `listen.tls` 留空（省略该属性）即可使用 HTTP。HTTP 的账号与素材数据以明文传输，开放监听时可将 Windows 防火墙入站范围限定为局域网。修改配置后执行 `Restart-Service VfxTemplateLibrary`。

启动窗口和业务启动日志会显示实际使用的配置文件路径、监听地址和客户端更新目录。`0.0.0.0` 表示监听本机所有 IPv4 网卡，客户端填写服务端网卡的局域网 IPv4 地址。

服务端日志写入两个 EXE 同级的 `logs` 目录。业务日志文件名为 `application-YYYY-MM-DD.jsonl`，后端启动失败写入 `startup.log`，Windows 服务入口和后端进程的标准输出、错误输出写入 `service.log`。旧日志保留在原位置，更新时保留程序目录下的 `logs`。

临时前台运行可双击 `VfxTemplateServer.exe`。直接运行和安装服务时都默认使用程序目录内的 `server.json`。使用外置配置时，在命令行显式传入路径，或在安装服务时传入 `-Config`。正式常驻服务由 Windows 服务管理器启动 `VfxTemplateService.exe`。

后端升级时先停止服务，把新版 `release/server/` 中的发行文件更新到原程序目录，再启动服务。保留已有的 `server.json`、凭据文件和 `logs`。服务继续使用原来的正式素材库和 PostgreSQL。程序及配置路径沿用原址时，升级无需重新注册 Windows 服务。

### 发布桌面更新

发布包中的 `updates` 已包含配套安装包和版本清单，可直接使用。默认目录结构如下：

```text
VfxTemplateServer/
├─ VfxTemplateServer.exe
├─ VfxTemplateService.exe
├─ server.example.json
├─ server.json                 # 部署时复制示例并填写，升级保留
├─ database.dpapi              # 密码脚本生成，升级保留
├─ logs/                       # 运行日志，升级保留
├─ web/
└─ updates/
   ├─ VFX-Template-Library-<version>-Setup.exe
   └─ desktop-update.json
```

未配置 `desktopUpdateDirectory` 时读取上述 `updates`。若已有该配置，服务将继续使用配置指向的目录：把这两个文件放入该目录，或删除此配置后重启以恢复默认目录。服务启动输出会显示最终使用的更新目录。

自行构建时，`npm.cmd run release:win` 从 `package.json` 自动生成版本号、安装包大小和 SHA-256，输出到 `release/`。将安装包先复制到更新目录，再替换同次构建的 `desktop-update.json`，保留原文件名。不要手工修改清单的版本、大小或校验值。替换更新文件无需重启；修改更新目录配置需要重启。

客户端在登录页或侧栏点击「检查更新」，连接当前配置的服务地址并比对版本号。用户确认后下载安装包，核对大小和 SHA-256，再启动安装程序并退出客户端。

可直接在浏览器访问 `http://服务端IP:8787/api/desktop-update` 排查更新：正常返回 `release.version`、`release.bytes`、`release.sha256`；遇到清单缺失、格式错误、安装包缺失或大小不符时会返回明确错误，支持带 BOM 的 UTF-8 JSON。

`GET /api/desktop-update` 和 `GET /api/desktop-update/{version}` 无需登录，用于检查版本和下载安装包。网页端也通过这两个接口提供「下载客户端」。

### 迁移与恢复

更换素材库路径或增量恢复数据库时，先停止服务，在服务主机执行维护命令，完成后再启动服务。迁移会复制和校验素材，并更新配置文件中的 `libraryRoot`。增量恢复只导入新模板 ID，先准备对应素材。

```powershell
Stop-Service VfxTemplateLibrary
.\VfxTemplateServer.exe $config migrate-storage 'F:\VFX\Library'
# 或使用 restore-backup 'E:\VFX\Backups\vfx-xxxxxxxx.dump'
Start-Service VfxTemplateLibrary
```

## 使用

- **管理员**可新增、发布模板，在详情页编辑标题、标签和描述，管理回收站，并在「用户管理」中创建、修改或删除用户，以及调整角色、停用账号和重置密码。不能删除当前登录账号；最后一个启用的管理员无法删除、停用或降为普通用户。
- **工具箱**提供数据库备份。所有素材按原文件保存，不提供压缩功能；下载使用 ZIP 容器打包，文件不压缩。
- **账号**点击右上角头像可修改密码或退出登录。密码至少 6 位，修改自己的密码时验证当前密码，成功后重新登录。
- **普通用户**可搜索、查看、预览和下载已发布模板。模板和用户业务 API 都需要登录，客户端更新接口允许匿名访问。
- **录入**时管理员可拖入或选择任意本机项目文件、目录。预检和 MOV 预览在客户端本地完成。点击「发布模板」后，仅上传选中的工程、预览和素材，再归档到 `libraryRoot`。渲染序列默认「首中尾帧」，每组保留实际首帧、实际尾帧和最接近时间中点的内部帧，距离相同时取较早的一帧。选择「完整」可录入所有实际帧。ABC 缓存默认关闭，勾选后录入 `.abc` 文件。新录入的渲染序列、ABC 和贴图均按原文件归档，历史 ZIP 仍可读取。
- **打开工程**在桌面客户端中可直接打开共享模板目录，或自动识别本机已安装的 Houdini 版本直接打开只读共享模板工程。
- **网页端**提供浏览、预览和客户端下载。录入统一通过桌面客户端完成。
- **预览**列表只预载可见卡片的视频元数据，鼠标悬停时播放，移出时暂停。详情及录入预检使用播放控件。
- **导出**可下载精简包或完整包。完整包包含本次实际收录的依赖。归档路径调整后，工程内的原路径引用可能需要在 Houdini 或 Nuke 中重连。

## OmniDCC 集成

本项目支持与 [OmniDCC](https://github.com/Zylvia-lin/OmniDCC.git)（原 FX Agent）只读联动，提供模板查询与 MOV 预览接口：

- **桌面端自动联动**：桌面客户端登录后会自动将连接信息同步到本地 `fx-agent-catalog.json`，供本机 OmniDCC 读取。
- **服务主机直连**：在服务主机上可将环境变量 `VFX_USER_DATA` 指向后端配置所在目录，使其读取服务端生成的 `fx-agent-catalog.json`。

## 开发与验证

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run start:server -- 'D:\VFX\server.json'
# 另开终端启动桌面端
npm.cmd start
npm.cmd run typecheck
npm.cmd test
```

PostgreSQL 集成测试通过 `VFX_TEST_PG_PORT` 开启，使用专用临时实例和有建库权限的 `vfx_test` 测试账号。每次运行创建并清理独立的随机命名测试库。

素材归档与备份设计见 [特效模板库设计](docs/特效模板库设计.md)。
