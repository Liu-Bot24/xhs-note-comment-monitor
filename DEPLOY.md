# 部署与登录排查

## 已经出现「未取得二维码」

如果工作台能打开，但任务一直停在「等待采集」，先保留原项目目录、数据目录、运行账号和已排队的任务。模型测试成功只说明模型能响应，生成登录二维码另需采集服务在运行环境内成功启动 Firefox 并访问小红书。

在运行采集服务的机器上操作。使用容器时，在同一镜像和用户环境中检查，不能只在宿主机安装浏览器。以下命令均在项目根目录执行。

1. 记录当前启动命令、服务账号、数据目录和环境变量。备份 SQLite 时使用 SQLite 备份工具，或在服务停止后连同 WAL 文件一致备份。保留 Unix 服务账号的私有密钥目录。不要把这些内容放进公开仓库。
2. 用 Git 安装的版本执行 `git status --short`，确认无本地改动后用 `git pull --ff-only` 更新。同一目录运行的服务应先在维护窗口内停止，再替换依赖。下载源码包安装时，另外解压新代码，按原来的绝对路径指定 `XHS_DATA_DIR`，保留原数据。
3. 按下面的系统步骤安装。执行 `npm run doctor` 检查本地环境，再执行 `npm run doctor:login` 验证真实登录页。后者不扫码、不返回二维码内容，不接管工作台已有会话。
4. 使用原来的命令、用户和环境重启采集服务。不要同时启动两套服务或把原数据目录换成新空目录。刷新浏览器后，在「最近采集任务」核对原任务 ID 和数量。已排队的链接无需再次导入。处于「访问受限」暂停状态的队列需要在限制解除后手动恢复。

## Windows

使用 Node.js 22.13 或更高版本和 PowerShell 7。模型密钥、腾讯文档授权和小红书登录态由服务所在 Windows 账号保护。请确保安装和运行时使用同一账号。

```powershell
node --version
npm ci --omit=dev
npm run browser:install
npm run doctor:login
npm start
```

## Linux

以 Debian 或 Ubuntu 的普通服务账号为例。使用 Node.js 22.13 或更高版本。安装操作系统依赖需要管理员权限，下载浏览器和运行应用用普通账号。若管理员环境中的 Node 版本不同，请用受信任的 Node 绝对路径执行系统依赖安装命令。

```sh
node --version
npm ci --omit=dev
sudo node node_modules/playwright/cli.js install-deps firefox
npm run browser:install
npm run doctor:login
npm start
```

`npm run browser:install` 安装锁文件指定版本对应的 Firefox，并做一次启动检查。默认目录是项目内的 `output/playwright/engines`。也可在安装和每次启动时都设置同一个绝对路径 `PLAYWRIGHT_BROWSERS_PATH`。已有可用的 Playwright 用户缓存仍然支持，不要只装普通发行版 Firefox。

升级 Playwright 后应重新执行浏览器安装。服务账号需要读取和执行浏览器、写入临时目录和数据库的权限。Unix 上保留服务账号的 HOME 和 `~/.xhs-note-export/`，目录权限 700、密钥文件 600，切换系统账号或只复制数据库不能保证凭据可恢复。不要把密钥文件当作公开部署包的一部分。

如使用系统服务，以 `systemd` 为例，以下是参考配置。替换用户名、路径和 Node 可执行文件，准备好服务账号可写的数据目录和 HOME。已有安装请沿用原数据路径。

```ini
[Unit]
Description=XHS Note and Comment Monitor
After=network-online.target

[Service]
User=xhs
WorkingDirectory=/opt/xhs-note-comment-monitor
Environment=HOME=/home/xhs
Environment=XHS_DATA_DIR=/var/lib/xhs-note-comment-monitor
Environment=PLAYWRIGHT_BROWSERS_PATH=/opt/xhs-note-comment-monitor/output/playwright/engines
ExecStart=/usr/bin/node service/server.mjs --with-ai
Restart=on-failure
UMask=0077

[Install]
WantedBy=multi-user.target
```

## 从另一台机器访问

默认网页模式使用本机 8794 端口，巡查结果和模型配置使用 8796。两个端口都只监听 127.0.0.1。个人远程访问可以在自己的电脑上同时转发两个端口。

```sh
ssh -N -L 8794:127.0.0.1:8794 -L 8796:127.0.0.1:8796 user@server
```

然后在本机打开 [采集首页](http://127.0.0.1:8794/) 和 [巡查结果](http://127.0.0.1:8796/ai/)。若使用实验性单页接口模式，把 8794 替换为 8795。通过团队代理提供采集首页时，模型组件仍仅限本机访问。代理不得缓存登录页和 `/api/qr.png`，请勿将接口直接暴露到公网。端口转发只解决操作员访问工作台的问题，服务所在网络仍须能访问小红书。

## 诊断编号

| 看到的编号 | 接下来检查 |
|---|---|
| `firefox_missing` | 在服务账号下执行 `npm run browser:install`，确认安装路径和服务运行时环境相同。 |
| `firefox_deps` | 在 Linux 服务器或容器镜像内安装 Playwright 的 Firefox 系统依赖。 |
| `firefox_permission`、`firefox_launch` | 执行 `npm run doctor -- --paths`，检查浏览器执行权限、临时目录、系统架构和内存。路径可能包含用户名，请勿公开。 |
| `login_dns`、`login_network`、`login_timeout` | 检查服务所在机器或容器的 DNS、网络、代理和出站访问。 |
| `login_tls`、`login_origin` | 核对时间、证书和重定向目标，不要关闭证书校验。 |
| `login_restricted` | 小红书要求验证或限制访问。先核实官方页面状态，不要持续重试。 |
| `login_http`、`qr_http` | 登录页或二维码资源请求失败，结合 HTTP 状态排查。 |
| `login_dialog`、`qr_missing`、`qr_image`、`qr_capture` | 登录弹窗、二维码元素、图片加载或截图阶段异常，运行 `npm run doctor:login`。 |
| `qr_expired`、`login_confirm` | 检查是否已在手机上确认。二维码失效后重新获取。 |

自检通过但浏览器看不到图片时，查看 `GET /api/status` 的 `hasCode` 和 `loginIssue`。如果服务已取得二维码，检查前端到服务的代理、缓存、请求路径是否一致，再检查是否有多个进程在轮流响应。请勿发送二维码、Cookie、Token、密钥、浏览器存储或完整请求头。反馈时只需要系统版本、Node 和 Playwright 版本、诊断编号及 HTTP 状态。

[Playwright 浏览器和系统依赖说明](https://playwright.dev/docs/browsers) · [服务配置和接口](SERVICE.md)
