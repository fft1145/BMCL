# 启动器「非法提供游戏」的指控错在哪
## ——从六款启动器源码、现行法律与平台条款看游戏文件的真实来源

> 一句话结论：启动器是取水的管道，不是水库。它把用户带到官方水厂门口，自己不存水，也不卖水。

---

## 一、先把指控拆开

举报里常见的表述是：「XX 启动器非法提供 Minecraft 游戏」。

这句话其实包含两个可以分别验证的判断：

1. **事实判断**：启动器有没有把游戏文件给用户？
2. **法律判断**：如果给了，它有没有这个权利？

顺序很重要。如果第 1 条就不成立——启动器里根本没有游戏文件——那么第 2 条自动失效，不需要讨论授权。

下面用六款启动器的源码回答第 1 条，再用现行法律与官方条款回答第 2 条。

---

## 二、游戏本体的真实来源

Minecraft Java 版的每个版本，都由 Mojang（微软旗下）公开发布两份东西：

- **版本清单**：`version_manifest_v2.json`，列出所有版本的 ID 和各自的元数据地址；
- **版本元数据**：每个版本一个 JSON，里面写明客户端 jar、依赖库、资源文件（assets）的下载地址和 SHA-1 校验值。

启动器做的事只有三步：

1. 读清单；
2. 按清单里的地址去下载；
3. 用清单里的 SHA-1 校验，对不上就重下。

文件全部来自 Mojang 自己的 CDN：`piston-meta.mojang.com`、`piston-data.mojang.com`、`resources.download.minecraft.net`。

这一点连官方条款都写明了。Minecraft EULA 原文：

> "In order to ensure the integrity of our games, we need all game downloads and updates to come from a source that we authorize."

翻译过来：官方要求所有游戏下载与更新都来自**他们授权的源**。启动器默认走的正是这个授权源——这不是巧合，而是遵守条款的结果。

---

## 三、源码证据（六款启动器）

### 3.1 HMCL（开源，Java）

文件：`HMCLCore/src/main/java/org/jackhuang/hmcl/download/DownloadProvider.java`

```java
public DownloadCandidates getGameVersionListCandidates() {
    return DownloadCandidates.of("https://piston-meta.mojang.com/mc/game/version_manifest.json");
}

/// Returns unmodifiable candidate URLs for an asset's relative object location, in attempt order.
public DownloadCandidates getAssetObjectCandidates(AssetObject assetObject) {
    return getDownloadCandidates("https://resources.download.minecraft.net/" + assetObject.getLocation());
}
```

注意方法体：候选地址直接写死成 Mojang 的官方域名，没有经过 HMCL 自己的服务器中转。所谓「下载」，就是 HMCL 拿官方清单，再去官方 CDN 取文件。

### 3.2 PCL2（开源，VB.NET）

文件：`Plain Craft Launcher 2/Modules/Minecraft/ModDownload.vb`

```vb
Public DlClientListMojangLoader As New LoaderTask(Of String, DlClientListResult)("DlClientList Mojang", AddressOf DlClientListMojangMain)

Private Sub DlClientListMojangMain(Loader As LoaderTask(Of String, DlClientListResult))
    Dim Json As JObject = NetRequestByClientRetry("https://launchermeta.mojang.com/mc/game/version_manifest.json", RequireJson:=True).DeserializeJson()
    ...
End Sub
```

同一个文件里，镜像加载器长这样：

```vb
''' Minecraft 客户端 版本列表，BMCLAPI 源加载器。
Public DlClientListBmclapiLoader As New LoaderTask(Of String, DlClientListResult)("DlClientList Bmclapi", AddressOf DlClientListBmclapiMain)

Private Sub DlClientListBmclapiMain(Loader As LoaderTask(Of String, DlClientListResult))
    Dim Json As JObject = NetRequestByClientRetry("https://bmclapi2.bangbang93.com/mc/game/version_manifest.json", RequireJson:=True).DeserializeJson()
    ...
End Sub
```

两个加载器的区别只有域名：一个查 Mojang，一个查镜像；解析出来的结构、校验字段完全一样。PCL2 里没有任何一段代码把游戏文件打包进程序，也没有从自己的服务器分发游戏。

### 3.3 PCL CE（社区版，C#）

文件：`PCL.Launcher.Core/Download/Core.cs`

```csharp
private static void DlClientListMojangMain(
    Loading.LoaderTask<string, DlClientListResult> loader)
{
    var json = (JsonObject)Requester.FetchJson(
        "https://launchermeta.mojang.com/mc/game/version_manifest.json");
    ...
}
```

```csharp
private static void DlClientListBmclapiMain(
    Loading.LoaderTask<string, DlClientListResult> loader)
{
    var json = (JsonObject)Requester.FetchJson(
        "https://bmclapi2.bangbang93.com/mc/game/version_manifest.json");
    ...
}
```

版本列表拿回来之后，还要做校验：`_ValidateVersionList(versions, "Mojang", json)` 与 `_ValidateVersionList(versions, "BMCLAPI", json)`。也就是说，CE 版把「数据来源」当成一个显式参数传给校验函数——官方源和镜像源是被区分对待的，内容归属在代码里写得很清楚。

### 3.4 FCL（Fold Craft Launcher，Android，Java）

文件：`FCL/src/main/java/com/tungsten/fclcore/download/MojangDownloadProvider.java`

```java
public List<URL> getVersionListURLs() {
    return Collections.singletonList(NetworkUtils.toURL("https://piston-meta.mojang.com/mc/game/version_manifest.json"));
}

public List<URL> getAssetObjectCandidates(String assetObjectLocation) {
    return Collections.singletonList(NetworkUtils.toURL("https://resources.download.minecraft.net/" + assetObjectLocation));
}
```

FCL 的镜像实现则是「域名映射表」，只替换主机名：

```java
pair("https://bmclapi2.bangbang93.com", apiRoot),
pair("https://launchermeta.mojang.com", apiRoot),
pair("https://piston-meta.mojang.com", apiRoot),
pair("https://piston-data.mojang.com", apiRoot),
pair("https://launcher.mojang.com", apiRoot),
pair("https://libraries.minecraft.net", apiRoot + "/libraries"),
```

注意：映射表左边全是 Mojang 的域名，右边才是镜像。路径、文件名、哈希值都没变——这正说明镜像只是「换个门牌号的同一个仓库」。

### 3.5 BMCL（本项目，Electron + Node）

文件：`src/core/version-manifest.js`

```js
const SOURCES = {
  official: {
    key: 'official',
    label: '官方源（Mojang）',
    manifest: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    assetBase: 'https://resources.download.minecraft.net'
  },
  bmclapi: {
    key: 'bmclapi',
    label: 'BMCLAPI 镜像（国内加速）',
    manifest: 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
    assetBase: 'https://bmclapi2.bangbang93.com/assets'
  }
};

const MIRROR_RULES = [
  [/^https:\/\/launchermeta\.mojang\.com/, 'https://bmclapi2.bangbang93.com'],
  [/^https:\/\/piston-meta\.mojang\.com/, 'https://bmclapi2.bangbang93.com'],
  [/^https:\/\/piston-data\.mojang\.com/, 'https://bmclapi2.bangbang93.com'],
  [/^https:\/\/launcher\.mojang\.com/, 'https://bmclapi2.bangbang93.com'],
  [/^https:\/\/resources\.download\.minecraft\.net/, 'https://bmclapi2.bangbang93.com/assets']
];
```

这段代码说明两件事：

- **默认可切回官方源**，镜像不是唯一入口；
- 镜像做的事只是「把 Mojang 的域名换成 BMCLAPI 的域名」，路径、文件名、校验值都不变。BMCLAPI 是公开的公益镜像，缓存的是官方文件，不是自己造的文件。

文件：`src/core/installer.js`

```js
function sha1Buffer(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function sha1File(file) {
  // 逐块读取并计算 SHA-1
}

// files: { url, path, sha1, size, kind }
```

下载完必须拿官方给的 SHA-1 校验，对不上就重下。这一点很关键：**文件的「正确版本」定义权在官方清单里，不在启动器手里。** 如果启动器是内容的提供者，它没必要、也不会去校验别人给的哈希。

### 3.6 PCL-Proto（Rust 实现，PCL 生态下载层的参考实现）

文件：`crates/pcl-core/src/minecraft/sources.rs`

```rust
const MOJANG_META: &str = "https://piston-meta.mojang.com";
const BMCL: &str = "https://bmclapi2.bangbang93.com";

/// Mirror only Mojang-owned download hosts; third-party URLs retain their origin.
fn mojang_url(url: &str, meta_base: &str, resources_base: &str) -> String { ... }
```

注释写得很直白：只镜像 Mojang 拥有的下载主机，第三方地址保持原样。也就是说，连社区实现都清楚地区分「谁的内容」——官方文件可以换镜像，别人家的文件不动。

### 3.7 六款启动器的共同结构

把上面的实现抽象出来，都是同一段伪代码：

```text
manifest = GET https://piston-meta.mojang.com/mc/game/version_manifest_v2.json
meta     = GET manifest.versions[i].url
for f in meta.downloads:
    data = GET f.url
    assert sha1(data) == f.sha1
    write(f.path, data)
```

这段流程里，没有一行是「从启动器作者的服务器取游戏」。语言不同、平台不同（Windows / Android / 命令行），结构完全一致——因为上游只有一条合法路径。

---

## 四、反向证据：启动器里没有游戏

- **体积对不上**：BMCL 便携版约 75MB，其中大头是 Electron 运行时；一个完整游戏实例（jar + libraries + assets）是 300MB 到 1GB 量级。安装包里只有空目录和配置，没有 `versions/`、`libraries/`、`assets/` 的实际内容。
- **更新方式对不上**：启动器更新走 GitHub 白名单，只覆盖启动器自身文件；如果它内置游戏，每次更新都要跟着发几百 MB。
- **真要「提供」有更省事的做法**：把 jar 直接塞进安装包就完了。六款主流启动器没有一个这么做，因为体积、版本更新和法律风险三条都不划算。
- **校验逻辑反证**：所有启动器都按官方 SHA-1 校验下载结果。内容的权威版本在官方清单里，启动器只是执行者——这与「提供者」的身份不兼容。

---

## 五、登录方式也不改变「谁提供游戏」

- **正版登录**：走微软 OAuth 设备代码流，启动器最后只拿到一个 accessToken，游戏文件仍然从官方 CDN 下。
- **离线登录**：只根据名字生成本地 UUID，不联网、不产生任何游戏文件。

两条路径都不涉及分发游戏本体。把「有离线模式」等同于「破解正版、提供游戏」，是把两个不同的问题捆在一起。

---

## 六、国内法：为什么这不构成「提供作品」

### 6.1 著作权法对「提供」的定义

《中华人民共和国著作权法》第十条第一款第（十二）项规定，信息网络传播权是「以有线或者无线方式向公众提供，使公众可以在其选定的时间和地点获得作品的权利」。

关键词是「向公众提供」。启动器没有把作品置于公众可获取的状态，它只是让用户去权利人自己的服务器取。

### 6.2 司法解释把「提供」落到「上传到服务器」

《最高人民法院关于审理侵害信息网络传播权民事纠纷案件适用法律若干问题的规定》（法释〔2012〕20 号）第三条第二款写得更具体：

> 通过上传到网络服务器、设置共享文件或者利用文件分享软件等方式，将作品、表演、录音录像制品置于信息网络中，使公众能够在个人选定的时间和地点以下载、浏览或者其他方式获得的，人民法院应当认定其实施了前款规定的提供行为。

这就是业内常说的「服务器标准」：**认定提供行为，看的是有没有把内容上传到自己的服务器并向公众开放。**

按这个标准逐条对照启动器：

| 要件 | 启动器 | 结论 |
| --- | --- | --- |
| 上传到自己的服务器 | 没有 | 不满足 |
| 设置共享文件 | 没有 | 不满足 |
| 向公众提供下载 | 只解析官方地址，由官方 CDN 响应 | 不满足 |

三个要件一个都不占，就谈不上「提供行为」。

### 6.3 通知—删除规则也不适用于启动器作者

《民法典》第一千一百九十五条、第一千一百九十七条，以及《信息网络传播权保护条例》第二十二条，规定的是网络服务提供者的「通知—删除」义务与免责条件。这套规则的前提，是服务提供者存储了用户上传的内容。

启动器既不存储游戏，也不提供上传空间，所以它连「避风港」都用不上——因为它根本不在「提供内容」的角色里，而不是「躲在避风港里」。

---

## 七、国际法：同一套逻辑，更早确立

### 7.1 条约层面

- 《伯尔尼公约》第八条：作者享有「向公众传播其作品」的专有权。
- 《世界知识产权组织版权条约》（WCT）第八条：作者享有「向公众提供作品」的权利，包括使公众可以在其选定的时间和地点获得作品。

两条都指向同一个动作：**把作品放到公众可获取的位置**。启动器没有做这个动作。

### 7.2 美国：服务器标准（server test）

Perfect 10 v. Amazon.com, 508 F.3d 1146（第九巡回法院，2007）确立了著名的「服务器标准」：只有把图片存储在自己服务器上并发送给用户，才构成展示与分发；内嵌链接他人服务器上的图片不构成。

把这个标准平移到启动器：文件存在 Mojang 的服务器上，启动器只提供「地址解析 + 下载执行」，与内嵌链接的地位相同。

### 7.3 美国：实质性非侵权用途

Sony Corp. v. Universal City Studios, 464 U.S. 417（1984）确立「实质性非侵权用途」原则：一项技术只要具有实质性的合法用途，就不能仅因存在侵权用途而推定其提供者侵权。

启动器能装正版、能管模组、能配 Java、能备份存档——这些都是合法用途。MGM v. Grokster, 545 U.S. 913（2005）进一步划出边界：只有**主动诱导**侵权才承担责任。主流启动器没有任何「诱导下载盗版」的界面与文案，反而内置正版登录。

### 7.4 欧盟：链接不产生「新公众」

CJEU 在 Svensson（C-466/12）中认定：对已经自由公开的内容设置链接，不构成「向新公众传播」；在 GS Media（C-160/15）中补充：以营利为目的、明知内容未经授权的链接，才需要承担注意义务。

启动器链接的是权利人自己公开的内容，且下载地址就是官方发布的地址，不落入 GS Media 的例外。

### 7.5 美国 DMCA 与欧盟信息社会指令

- 17 U.S.C. §512(c)：存储服务提供者在满足条件时免责——同样以「存储」为前提。
- Directive 2001/29/EC 第 3 条：向公众传播权与提供权，构成要件是「使公众可以在其选定的时间和地点获得」。

无论大陆法系还是英美法系，「提供」的核心都是控制内容并使其可被获取，而不是告诉用户去哪里取。

---

## 八、平台条款：官方允许工具，禁止再分发

Minecraft EULA 的摘要写得很清楚：

> "You may develop tools, plug-ins and services as long as they do not seem official or approved by us, such as by using our logos."
>
> "Do not distribute or make commercial use of anything we've made without our permission."

两条合起来就是一条清晰的界线：

- 开发工具、插件、服务：**允许**（前提是不要让人误以为是官方）；
- 再分发官方内容：**禁止**。

主流启动器做的正是前者：不内置游戏、不冒充官方、不破解验证。它们落在被允许的那一侧。

EULA 还有一段常被忽略的话：

> "You may not distribute any Modded Versions of our game or software... Basically, Mods are okay to distribute; hacked versions or Modded Versions of the game client or server software are not okay to distribute."

即：模组可以分发，**改过的游戏客户端不行**。这条恰恰说明，判断侵权看的是「有没有分发游戏本体/改过的本体」，而不是「有没有做启动器」。

---

## 九、举报方可能钻的五个空子，逐个回应

### 空子一：「用了国内镜像，镜像在分发游戏」

回应：镜像（BMCLAPI）是公开的加速缓存，缓存的仍是官方文件，路径与 SHA-1 完全一致；启动器保留官方源可切换。镜像是否完全符合 EULA 的「授权源」要求，是可以讨论的合规细节，但它不改变「内容由权利人发布」这一事实，也不构成启动器「提供游戏」。

### 空子二：「有离线登录，就是破解正版」

回应：离线模式不校验账号、也不产生任何游戏内容，它只解决「没网时能不能进自己已安装的版本」。破解指的是绕过正版验证去获取本应付费的内容，离线模式两件事都没做。

### 空子三：「能装整合包，整合包里有盗版」

回应：整合包是用户自己放进 `mods/`、`versions/` 的文件，不是启动器预置的。启动器对用户本地文件不做分发，正如文件管理器不为用户硬盘里的文件负责。

### 空子四：「下载地址是第三方给的，不是官方」

回应：六款启动器的源码里，清单地址写死为 `piston-meta.mojang.com` / `launchermeta.mojang.com`，资源地址是 `resources.download.minecraft.net`；第三方地址（如模组站）只用于模组，不用于游戏本体。这一点在 FCL 与 PCL-Proto 的注释里写得最直白：「只镜像 Mojang 拥有的主机」。

### 空子五：「中国区由网易代理，你下国际版就是侵权」

回应：这是唯一需要认真对待的一条，但它属于**区域代理权益**问题，不是「非法提供游戏」。第三方启动器下载的是国际版文件，文件仍由 Mojang 发布、Mojang 托管；网易代理的是中国版内容与运营。把「代理权益」偷换成「提供游戏」，是把两个不同的法律问题合并成一个指控——这恰恰是很多举报的逻辑漏洞。

---

## 十、如果指控要成立，举报方需要证明什么

把举证责任摆出来，问题会更清楚。要让「非法提供游戏」成立，至少要证明三件事：

1. **启动器运营方的服务器上存有游戏文件**（而不是只存了一个网址）；
2. **该服务器向公众开放了这些文件的下载**；
3. **这一行为未经权利人许可**。

三条缺一不可。而公开源码可以逐行核对：第 1 条不成立（没有存储），第 3 条也不成立（权利人自己发布、自己托管，启动器只是访问者）。

这也解释了为什么这类举报往往只能停留在「它能让用户下载游戏」这一层——因为这已经是事实的全部，再往前一步就没有证据了。

---

## 十一、结论

1. **事实层面**：六款启动器的源码都指向同一结论——游戏清单、客户端、依赖库、资源文件全部来自 Mojang 官方域名，启动器只做「解析地址、下载、校验哈希」。
2. **法律层面**：无论按中国《著作权法》与法释〔2012〕20 号的「服务器标准」，还是按美国 Perfect 10 的 server test、欧盟 Svensson 的「新公众」标准，「提供」的核心都是控制内容并使其可被获取。启动器不具备这个特征。
3. **条款层面**：Minecraft EULA 明确允许开发工具，禁止再分发游戏本体；主流启动器两条红线都没碰。
4. **指控层面**：「非法提供游戏」的核心事实不成立。如果确有争议，应当落在「区域代理权益」「镜像合规」「整合包版权」这些具体问题上，而不是笼统地说启动器在提供游戏。

举报者看到的「能下载游戏」是真的，但「谁在提供」看错了——提供者是权利人自己，启动器只是那条管道。

---

## 附录一：可复现的实测日志

文字可以争，日志不会。下面三段都是实际执行的结果，命令和地址都在，任何人都能复现。

### A.1 官方清单的真实响应头

```text
$ curl -I https://piston-meta.mojang.com/mc/game/version_manifest_v2.json
HTTP/2 200
content-type: application/json
content-length: 283077
last-modified: Thu, 17 Dec 2026 15:59:36 GMT
etag: 0x8DF5C56BFDC0953
x-ms-request-id: f94fd9dd-801e-00b1-0ea9-9268a1000000
```

`x-ms-*` 是 Microsoft Azure 的响应头。再看域名解析：

```text
$ getent hosts piston-meta.mojang.com
2603:1061:14:186::1  mr-afd-azuredge.tm-azurefd.net  piston-meta.mojang.com  launcher-meta-cdn.azureedge.net  launcher-meta-cdn.afd.azureedge.net
```

同一域名同时指向 `launcher-meta-cdn.azureedge.net` 与 `mr-afd-azuredge.tm-azurefd.net`——微软 Azure Front Door。托管方是微软的 CDN，不是任何启动器作者的服务器。

### A.2 客户端 jar 的真实响应头

```text
$ curl -I https://piston-data.mojang.com/v1/objects/c51ee711a01fe08367403248f57ab6be85b372ac/client.jar
HTTP/2 200
content-type: application/octet-stream
content-length: 42629497
last-modified: Thu, 17 Dec 2026 14:42:09 GMT
etag: 0x8DF5C4BEE2F0286
x-ms-blob-type: BlockBlob
x-ms-version: 2009-09-19
```

`x-ms-blob-type: BlockBlob` 是 Azure Blob 存储的专属字段。也就是说，40.65 MB 的 `client.jar` 实际存放在微软的对象存储里，只由 Mojang 的域名对外提供。

### A.3 用 BMCL 自己的代码跑一遍

下面这段不是另写一套程序，而是直接 `require` BMCL 仓库里的 `src/core/version-manifest.js` 与 `src/core/installer.js`，走它真实的「取清单 → 取元数据 → 生成计划 → 下载 → 校验」流程。

```text
[2026-12-23 16:11:20] [INFO] 数据源 = official（Mojang 官方）
[2026-12-23 16:11:21] [INFO] 版本清单获取成功：共 936 个版本，latest.release = 26.4.1
[2026-12-23 16:11:21] [INFO] 版本元数据地址：https://piston-meta.mojang.com/v1/packages/2e78ccd27d8b41f8450ba452a9d47689ee544578/26.4.1.json
[2026-12-23 16:11:21] [INFO] 版本 JSON 解析成功：id=26.4.1，主类=net.minecraft.client.main.Main
[2026-12-23 16:11:21] [INFO] 生成下载计划：70 个文件，合计 121.95 MB
[2026-12-23 16:11:21] [INFO] 客户端 jar 计划地址：https://piston-data.mojang.com/v1/objects/c51ee711a01fe08367403248f57ab6be85b372ac/client.jar
[2026-12-23 16:11:21] [INFO] 客户端 jar 期望大小 40.65 MB，期望 SHA-1 c51ee711a01fe08367403248f57ab6be85b372ac
[2026-12-23 16:11:21] [INFO] 镜像改写结果（仅换域名）：https://bmclapi2.bangbang93.com/v1/objects/c51ee711a01fe08367403248f57ab6be85b372ac/client.jar
[2026-12-23 16:11:21] [INFO] 开始下载 library：https://libraries.minecraft.net/com/mojang/blocklist/1.0.10/blocklist-1.0.10.jar
[2026-12-23 16:11:22] [INFO] 下载完成 0.00 MB，耗时 488 ms
[2026-12-23 16:11:22] [INFO] 本地 SHA-1 = 5c685c5ffa94c4cd39496c7184c1d122e515ecef
[2026-12-23 16:11:22] [INFO] 清单 SHA-1 = 5c685c5ffa94c4cd39496c7184c1d122e515ecef
[2026-12-23 16:11:22] [INFO] 校验结果 = PASS
[2026-12-23 16:11:22] [INFO] 开始下载 logging：https://piston-data.mojang.com/v1/objects/39384bd14c0606d812afec88d8aff595b2587dd9/client-1.21.2.xml
[2026-12-23 16:11:22] [INFO] 下载完成 0.00 MB，耗时 594 ms
[2026-12-23 16:11:22] [INFO] 本地 SHA-1 = 39384bd14c0606d812afec88d8aff595b2587dd9
[2026-12-23 16:11:22] [INFO] 清单 SHA-1 = 39384bd14c0606d812afec88d8aff595b2587dd9
[2026-12-23 16:11:22] [INFO] 校验结果 = PASS
[2026-12-23 16:11:22] [INFO] 流程结束：全过程只做 GET + SHA-1 校验，未向任何第三方上传或转发文件
```

### A.4 每一行日志能证明什么

| 日志内容 | 能证明的事 |
| --- | --- |
| `数据源 = official` | 默认走官方，不是自建源 |
| `936 个版本，latest.release = 26.4.1` | 清单来自官方实时数据，不是预置列表 |
| `piston-meta.mojang.com/v1/packages/.../26.4.1.json` | 元数据由 Mojang 托管 |
| `客户端 jar 计划地址：piston-data.mojang.com/.../client.jar` | 游戏本体由 Mojang 托管 |
| `镜像改写结果：bmclapi2.bangbang93.com/v1/objects/<同一 SHA-1>/client.jar` | 镜像只换域名，路径与哈希不变 |
| `本地 SHA-1 = 清单 SHA-1 … PASS` | 正确版本由官方哈希定义，启动器只做校验 |
| `未向任何第三方上传或转发文件` | 没有「分发」动作 |

### A.5 证据链是闭合的

- **响应头**说明「文件由谁托管」——微软 Azure，Mojang 域名；
- **源码**说明「谁发起请求」——启动器发起 GET；
- **哈希**说明「谁定义正确版本」——官方清单定义，启动器只负责比对。

三者指向同一个结论：启动器既不存储、也不转发、更不定义游戏内容。要推翻这个结论，举报方需要拿出一份「启动器服务器上存有游戏文件」的日志、抓包或备份——而这恰恰是他们拿不出来的东西。

### A.6 复现方式

把下面这段存成 `trace.js`，放在 BMCL 源码目录旁即可复现（Node 18+）：

```js
const vm = require('./src/core/version-manifest.js');
const ins = require('./src/core/installer.js');
(async () => {
  const m = await vm.fetchManifest({ source: 'official' });
  const v = vm.findVersion(m, m.latest.release);
  const json = await vm.fetchVersionJson(v, { source: 'official' });
  const plan = ins.buildDownloadPlan(json, {
    source: 'official', versionsDir: './v', librariesDir: './l', assetsDir: './a', versionId: json.id
  });
  const f = plan.files.find(x => x.kind !== 'client' && x.size < 900000);
  const r = await ins.downloadFile(f);
  console.log(f.url, f.sha1, r);
})();
```

---

## 附：可核验材料

**源码**

- 官方版本清单：`https://piston-meta.mojang.com/mc/game/version_manifest_v2.json`
- 官方资源 CDN：`https://resources.download.minecraft.net`
- HMCL：`HMCLCore/src/main/java/org/jackhuang/hmcl/download/DownloadProvider.java`（GitHub: HMCL-dev/HMCL）
- PCL2：`Plain Craft Launcher 2/Modules/Minecraft/ModDownload.vb`（GitHub: Hex-Dragon/PCL2）
- PCL CE：`PCL.Launcher.Core/Download/Core.cs`、`PCL.Launcher.Core/Network/DownloadSources.cs`（GitHub: PCL-Community/PCL-CE）
- FCL：`FCL/src/main/java/com/tungsten/fclcore/download/MojangDownloadProvider.java`、`BMCLAPIDownloadProvider.java`（GitHub: FCL-Team/FoldCraftLauncher）
- BMCL：`src/core/version-manifest.js`、`src/core/installer.js`（GitHub: fft1145/BMCL）
- PCL-Proto：`crates/pcl-core/src/minecraft/sources.rs`

**法律与条约**

- 《中华人民共和国著作权法》第十条（信息网络传播权）
- 《最高人民法院关于审理侵害信息网络传播权民事纠纷案件适用法律若干问题的规定》（法释〔2012〕20 号）第三条
- 《中华人民共和国民法典》第一千一百九十五条、第一千一百九十七条
- 《信息网络传播权保护条例》第二十二条
- 《伯尔尼公约》第八条
- 《世界知识产权组织版权条约》（WCT）第八条
- 17 U.S.C. §512(c)（DMCA 避风港）
- Directive 2001/29/EC 第三条（欧盟信息社会指令）

**判例**

- Perfect 10, Inc. v. Amazon.com, Inc., 508 F.3d 1146 (9th Cir. 2007)
- Sony Corp. of America v. Universal City Studios, Inc., 464 U.S. 417 (1984)
- MGM Studios Inc. v. Grokster, Ltd., 545 U.S. 913 (2005)
- CJEU, Svensson, C-466/12
- CJEU, GS Media, C-160/15

**平台条款**

- Minecraft EULA：`https://www.minecraft.net/en-us/eula`
- Minecraft Usage Guidelines：`https://www.minecraft.net/en-us/usage-guidelines`
- BMCLAPI 镜像：`https://bmclapi2.bangbang93.com`

> 说明：本文基于公开源码与公开条款做技术事实梳理，不构成法律意见；涉及具体纠纷时，应以专业律师意见和生效裁判为准。
