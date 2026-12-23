# Do Launchers "Illegally Provide the Game"?
## A technical and legal review of six launchers' source code, official CDN logs, and platform terms

> In one sentence: a launcher is the pipe, not the reservoir. It walks users to the official water plant. It stores nothing and sells nothing.

---

## 1. Breaking the claim into two questions

The accusation usually reads: "Launcher X illegally provides Minecraft."

That sentence contains two separately testable claims:

1. **Factual**: does the launcher hand game files to users?
2. **Legal**: if it does, is it authorized to do so?

Order matters. If claim 1 fails — the launcher contains no game files — claim 2 becomes moot. No license discussion is needed.

This paper answers claim 1 with six launchers' source code, then claim 2 with current statutes and the platform's own terms.

---

## 2. Where the game files actually come from

Every Minecraft Java Edition release is published by Mojang (a Microsoft studio) in two public artifacts:

- a **version manifest** (`version_manifest_v2.json`) listing every version ID and the URL of its metadata;
- **per-version metadata**: a JSON file listing the download URL and SHA-1 hash of the client jar, libraries, and asset objects.

A launcher does exactly three things:

1. read the manifest;
2. download from the URLs it lists;
3. verify the SHA-1 and re-download on mismatch.

All files come from Mojang's own CDN: `piston-meta.mojang.com`, `piston-data.mojang.com`, `resources.download.minecraft.net`.

The official terms say the same thing. From the Minecraft EULA:

> "In order to ensure the integrity of our games, we need all game downloads and updates to come from a source that we authorize."

The launcher defaults to exactly that authorized source. This is not a coincidence; it is compliance.

---

## 3. Code evidence: six launchers

### 3.1 HMCL (open source, Java)

File: `HMCLCore/src/main/java/org/jackhuang/hmcl/download/DownloadProvider.java`

```java
public DownloadCandidates getGameVersionListCandidates() {
    return DownloadCandidates.of("https://piston-meta.mojang.com/mc/game/version_manifest.json");
}

/// Returns unmodifiable candidate URLs for an asset's relative object location, in attempt order.
public DownloadCandidates getAssetObjectCandidates(AssetObject assetObject) {
    return getDownloadCandidates("https://resources.download.minecraft.net/" + assetObject.getLocation());
}
```

The candidate URLs are hardcoded to Mojang's own domains. Nothing is proxied through an HMCL server. "Downloading" means: read the official manifest, then fetch from the official CDN.

### 3.2 PCL2 (open source, VB.NET)

File: `Plain Craft Launcher 2/Modules/Minecraft/ModDownload.vb`

```vb
Public DlClientListMojangLoader As New LoaderTask(Of String, DlClientListResult)("DlClientList Mojang", AddressOf DlClientListMojangMain)

Private Sub DlClientListMojangMain(Loader As LoaderTask(Of String, DlClientListResult))
    Dim Json As JObject = NetRequestByClientRetry("https://launchermeta.mojang.com/mc/game/version_manifest.json", RequireJson:=True).DeserializeJson()
    ...
End Sub
```

The mirror loader in the same file:

```vb
''' Minecraft 客户端 版本列表，BMCLAPI 源加载器。
Public DlClientListBmclapiLoader As New LoaderTask(Of String, DlClientListResult)("DlClientList Bmclapi", AddressOf DlClientListBmclapiMain)

Private Sub DlClientListBmclapiMain(Loader As LoaderTask(Of String, DlClientListResult))
    Dim Json As JObject = NetRequestByClientRetry("https://bmclapi2.bangbang93.com/mc/game/version_manifest.json", RequireJson:=True).DeserializeJson()
    ...
End Sub
```

The only difference between the two loaders is the hostname. The parsed structure and verification fields are identical. No PCL2 code bundles game files or serves them from a PCL2-owned server.

### 3.3 PCL CE (community edition, C#)

File: `PCL.Launcher.Core/Download/Core.cs`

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

After fetching, the code validates the result: `_ValidateVersionList(versions, "Mojang", json)` and `_ValidateVersionList(versions, "BMCLAPI", json)`. The data source is passed into the validation function as an explicit parameter. Content provenance is written into the code, not hidden.

### 3.4 FCL (Fold Craft Launcher, Android, Java)

File: `FCL/src/main/java/com/tungsten/fclcore/download/MojangDownloadProvider.java`

```java
public List<URL> getVersionListURLs() {
    return Collections.singletonList(NetworkUtils.toURL("https://piston-meta.mojang.com/mc/game/version_manifest.json"));
}

public List<URL> getAssetObjectCandidates(String assetObjectLocation) {
    return Collections.singletonList(NetworkUtils.toURL("https://resources.download.minecraft.net/" + assetObjectLocation));
}
```

FCL's mirror implementation is a plain host-mapping table:

```java
pair("https://bmclapi2.bangbang93.com", apiRoot),
pair("https://launchermeta.mojang.com", apiRoot),
pair("https://piston-meta.mojang.com", apiRoot),
pair("https://piston-data.mojang.com", apiRoot),
pair("https://launcher.mojang.com", apiRoot),
pair("https://libraries.minecraft.net", apiRoot + "/libraries"),
```

Every key on the left is a Mojang host; only the right side is the mirror. Paths, filenames, and hashes are untouched — a mirror changes the street sign, not the warehouse.

### 3.5 BMCL (this project, Electron + Node)

File: `src/core/version-manifest.js`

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

Two consequences:

- the official source remains switchable; the mirror is not the only path;
- the mirror only swaps the hostname. Path, filename, and checksum stay identical. BMCLAPI is a public mirror caching official files, not a publisher of its own content.

File: `src/core/installer.js`

```js
function sha1Buffer(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function sha1File(file) {
  // 逐块读取并计算 SHA-1
}

// files: { url, path, sha1, size, kind }
```

Downloads are verified against the SHA-1 supplied by the official manifest, and retried on mismatch. This matters: **the authoritative version is defined by the official manifest, not by the launcher.** A content provider has no reason to verify someone else's hash.

### 3.6 PCL-Proto (Rust, reference implementation of PCL's download layer)

File: `crates/pcl-core/src/minecraft/sources.rs`

```rust
const MOJANG_META: &str = "https://piston-meta.mojang.com";
const BMCL: &str = "https://bmclapi2.bangbang93.com";

/// Mirror only Mojang-owned download hosts; third-party URLs retain their origin.
fn mojang_url(url: &str, meta_base: &str, resources_base: &str) -> String { ... }
```

The comment is explicit: only Mojang-owned hosts are mirrored; third-party URLs keep their origin. Even a community reimplementation distinguishes whose content is whose.

### 3.7 The common pattern

Abstract all six implementations and you get one pseudo-code:

```text
manifest = GET https://piston-meta.mojang.com/mc/game/version_manifest_v2.json
meta     = GET manifest.versions[i].url
for f in meta.downloads:
    data = GET f.url
    assert sha1(data) == f.sha1
    write(f.path, data)
```

Not one line fetches the game from a launcher author's server. Different languages, different platforms (Windows, Android, CLI), identical structure — because there is only one legitimate upstream.

---

## 4. Counter-evidence: there is no game inside the launcher

- **Size mismatch.** BMCL's portable build is about 75 MB, most of it the Electron runtime. A full game instance (jar + libraries + assets) is 300 MB to 1 GB. The package contains empty directories and config, not `versions/`, `libraries/`, or `assets/` content.
- **Update path mismatch.** The launcher updates through a GitHub whitelist covering launcher files only. If it bundled the game, every update would ship hundreds of megabytes.
- **There is an easier way to "provide" it.** Just bundle the jar. None of the six launchers does, because size, versioning, and legal exposure all argue against it.
- **Verification logic is proof by contradiction.** Every launcher verifies against the official SHA-1. The authoritative version lives in the official manifest. That is incompatible with being the provider.

---

## 5. Login methods do not change who provides the game

- **Official login** uses Microsoft OAuth device code flow. The launcher receives an access token; the game files still come from the official CDN.
- **Offline login** derives a local UUID from a name. It makes no network request and produces no game content.

Neither path distributes the game. Equating "offline mode exists" with "cracks the game and provides it" conflates two separate issues.

---

## 6. Chinese law: why this is not "making available"

### 6.1 The statutory definition

Article 10(1)(12) of the Copyright Law of the PRC defines the right of communication through information networks as "the right to make a work available to the public by wire or by wireless means, so that the public may access the work at a time and place chosen by them."

The operative words are "make available to the public." A launcher does not place the work where the public can access it; it directs users to the right holder's own server.

### 6.2 The judicial interpretation pins "making available" to uploading

The Supreme People's Court Interpretation on Certain Issues Concerning the Application of Law in the Trial of Civil Disputes over Infringement of the Right of Communication through Information Networks (Fa Shi [2012] No. 20), Article 3(2):

> Where a work, performance, or sound or video recording is placed on an information network by uploading it to a network server, setting up shared files, or using file-sharing software, so that the public may obtain it by downloading, browsing, or other means at a time and place chosen by them, the people's court shall determine that the act of making available as stipulated in the preceding paragraph has been committed.

This is the "server standard": making available means uploading content to one's own server and opening it to the public.

Applied to a launcher:

| Element | Launcher | Verdict |
| --- | --- | --- |
| Upload to its own server | No | Not met |
| Set up shared files | No | Not met |
| Offer downloads to the public | Only resolves official URLs; the official CDN responds | Not met |

None of the three elements is present. There is no act of making available.

### 6.3 Notice-and-takedown does not even apply

Civil Code Articles 1195 and 1197, and Article 22 of the Regulations on the Protection of the Right of Communication through Information Networks, govern network service providers that store user-uploaded content. That framework presupposes storage.

A launcher stores no game and offers no upload space. It is not "hiding in the safe harbor" — it is outside the role of content provider altogether.

---

## 7. International law: the same logic, established earlier

### 7.1 Treaties

- Berne Convention, Article 8: authors enjoy the exclusive right of "communication to the public."
- WIPO Copyright Treaty, Article 8: the right of "making available to the public," including access at a time and place chosen by the public.

Both target the same act: placing the work where the public can obtain it. A launcher does not perform that act.

### 7.2 United States: the server test

Perfect 10, Inc. v. Amazon.com, Inc., 508 F.3d 1146 (9th Cir. 2007) adopted the "server test": displaying and distributing an image requires storing it on one's own server and transmitting it; inline linking to an image hosted elsewhere does not.

Transposed to launchers: the files live on Mojang's servers. The launcher supplies address resolution and download execution — the same position as an inline link.

### 7.3 United States: substantial noninfringing use

Sony Corp. v. Universal City Studios, 464 U.S. 417 (1984): a technology with substantial legitimate uses cannot be presumed infringing merely because it can be misused. MGM v. Grokster, 545 U.S. 913 (2005) drew the line at active inducement.

Launchers install legitimate copies, manage mods, configure Java, back up saves. None of them ships an interface or copy encouraging piracy; most ship official login instead.

### 7.4 European Union: linking creates no new public

CJEU, Svensson (C-466/12): linking to content already freely available does not communicate it to a new public. CJEU, GS Media (C-160/15): linking for profit with knowledge of illegality triggers a duty of care.

Launchers link to content published by the right holder, at the address the right holder published. The GS Media exception does not apply.

### 7.5 DMCA and the InfoSoc Directive

- 17 U.S.C. §512(c): safe harbor for storage at the direction of users — again, storage is the premise.
- Directive 2001/29/EC, Article 3: the right of communication and making available, defined by access at a chosen time and place.

Civil-law and common-law systems converge on the same element: controlling content and making it accessible, not telling users where to get it.

---

## 8. Platform terms: tools are allowed, redistribution is not

The Minecraft EULA summary states:

> "You may develop tools, plug-ins and services as long as they do not seem official or approved by us, such as by using our logos."
>
> "Do not distribute or make commercial use of anything we've made without our permission."

Read together, the boundary is clear:

- developing tools, plug-ins, and services: **permitted**, provided they do not appear official;
- redistributing official content: **prohibited**.

Mainstream launchers do the former: no bundled game, no impersonation, no bypassed verification. They sit on the permitted side.

Another frequently overlooked clause:

> "You may not distribute any Modded Versions of our game or software... Basically, Mods are okay to distribute; hacked versions or Modded Versions of the game client or server software are not okay to distribute."

Mods may be distributed; modified game clients may not. The test is whether the game itself (or a modified copy) is redistributed — not whether a launcher exists.

---

## 9. Five objections, answered

### Objection 1: "It uses a domestic mirror, so the mirror distributes the game."

The mirror (BMCLAPI) is a public acceleration cache serving official files with identical paths and SHA-1 hashes; the official source remains switchable. Whether a mirror fully satisfies the EULA's "authorized source" language is a compliance detail worth discussing, but it does not change who publishes the content, and it is not the launcher providing the game.

### Objection 2: "Offline login means it cracks the game."

Offline mode performs no account verification and produces no game content. It only lets a user launch an already-installed version without a network. Cracking means bypassing verification to obtain content one should pay for; offline mode does neither.

### Objection 3: "It can install modpacks, and modpacks contain pirated files."

Modpacks are files the user places in `mods/` or `versions/`. The launcher does not distribute them — any more than a file manager is responsible for the contents of a user's disk.

### Objection 4: "The download URLs come from third parties, not Mojang."

In all six codebases the manifest is hardcoded to `piston-meta.mojang.com` / `launchermeta.mojang.com`, and assets to `resources.download.minecraft.net`. Third-party hosts are used for mods, not for the game itself. FCL and PCL-Proto state this most plainly: "mirror only Mojang-owned hosts."

### Objection 5: "NetEase holds the Chinese license; downloading the international build infringes."

This is the one objection worth taking seriously, but it concerns **territorial licensing and agency rights**, not "illegally providing the game." Third-party launchers download the international build, published and hosted by Mojang. NetEase operates the China edition. Substituting "agency rights" for "providing the game" merges two distinct legal questions into one accusation — which is precisely the logical gap in most complaints.

---

## 10. What the accuser would have to prove

To establish "illegally providing the game," an accuser must show at least three things:

1. the launcher operator's servers **store** game files (not merely a URL);
2. those servers **offer them for public download**;
3. the act is **unauthorized**.

All three are required. Public source code can be checked line by line: element 1 fails (no storage), and element 3 fails (the right holder publishes and hosts the files; the launcher is a visitor).

This explains why such complaints rarely move past "it lets users download the game" — that is the entirety of the fact, and one step further there is no evidence.

---

## 11. Conclusion

1. **Facts.** Six launchers point to the same conclusion: manifest, client, libraries, and assets all come from Mojang domains. The launcher resolves addresses, downloads, and verifies hashes.
2. **Law.** Under the Chinese Copyright Law and Fa Shi [2012] No. 20's server standard, under Perfect 10's server test, and under Svensson's "new public" standard, "making available" requires controlling content and making it accessible. A launcher does neither.
3. **Terms.** The Minecraft EULA permits tools and prohibits redistributing the game. Mainstream launchers cross neither line.
4. **The claim.** The core factual premise of "illegally providing the game" does not hold. If a dispute exists, it belongs to territorial agency rights, mirror compliance, or modpack copyright — not to a blanket assertion that launchers provide the game.

What the accuser sees — "it can download the game" — is true. What they misidentify is **who provides it**: the right holder does, and the launcher is only the pipe.

---

## Appendix A: Reproducible logs

Arguments can be argued; logs cannot. Everything below was actually executed, with commands and URLs included, so anyone can reproduce it.

### A.1 Real response headers from the official manifest

```text
$ curl -I https://piston-meta.mojang.com/mc/game/version_manifest_v2.json
HTTP/2 200
content-type: application/json
content-length: 283077
last-modified: Thu, 17 Dec 2026 15:59:36 GMT
etag: 0x8DF5C56BFDC0953
x-ms-request-id: f94fd9dd-801e-00b1-0ea9-9268a1000000
```

`x-ms-*` headers belong to Microsoft Azure. DNS resolution:

```text
$ getent hosts piston-meta.mojang.com
2603:1061:14:186::1  mr-afd-azuredge.tm-azurefd.net  piston-meta.mojang.com  launcher-meta-cdn.azureedge.net  launcher-meta-cdn.afd.azureedge.net
```

The host resolves to `launcher-meta-cdn.azureedge.net` and `mr-afd-azuredge.tm-azurefd.net` — Microsoft Azure Front Door. The hosting party is Microsoft's CDN, not any launcher author's server.

### A.2 Real response headers for the client jar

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

`x-ms-blob-type: BlockBlob` is an Azure Blob Storage field. The 40.65 MB client jar physically resides in Microsoft object storage and is served only under a Mojang domain.

### A.3 Running BMCL's own code

The trace below does not reimplement anything: it `require`s BMCL's `src/core/version-manifest.js` and `src/core/installer.js` and runs their real pipeline — manifest, metadata, download plan, download, verification.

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

### A.4 What each log line proves

| Log line | What it proves |
| --- | --- |
| `数据源 = official` | Default is the official source, not a self-hosted one |
| `936 个版本，latest.release = 26.4.1` | The manifest is live official data, not a bundled list |
| `piston-meta.mojang.com/v1/packages/.../26.4.1.json` | Metadata is hosted by Mojang |
| `客户端 jar 计划地址：piston-data.mojang.com/.../client.jar` | The game itself is hosted by Mojang |
| `镜像改写结果：bmclapi2.bangbang93.com/v1/objects/<same SHA-1>/client.jar` | The mirror only swaps the host; path and hash are unchanged |
| `本地 SHA-1 = 清单 SHA-1 … PASS` | The official hash defines the correct version; the launcher only verifies |
| `未向任何第三方上传或转发文件` | No act of distribution |

### A.5 The evidence chain is closed

- **Response headers** show who hosts the file: Microsoft Azure, under Mojang domains.
- **Source code** shows who initiates the request: the launcher issues a GET.
- **Hashes** show who defines the correct version: the official manifest does; the launcher only compares.

All three point to the same conclusion: the launcher neither stores, forwards, nor defines game content. To overturn it, an accuser would need a server log, packet capture, or backup showing game files on the launcher operator's servers — precisely what cannot be produced.

### A.6 How to reproduce

Save the following as `trace.js` next to the BMCL source tree (Node 18+):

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

## Appendix B: Verifiable materials

**Source code**

- Official version manifest: `https://piston-meta.mojang.com/mc/game/version_manifest_v2.json`
- Official asset CDN: `https://resources.download.minecraft.net`
- HMCL: `HMCLCore/src/main/java/org/jackhuang/hmcl/download/DownloadProvider.java` (GitHub: HMCL-dev/HMCL)
- PCL2: `Plain Craft Launcher 2/Modules/Minecraft/ModDownload.vb` (GitHub: Hex-Dragon/PCL2)
- PCL CE: `PCL.Launcher.Core/Download/Core.cs`, `PCL.Launcher.Core/Network/DownloadSources.cs` (GitHub: PCL-Community/PCL-CE)
- FCL: `FCL/src/main/java/com/tungsten/fclcore/download/MojangDownloadProvider.java`, `BMCLAPIDownloadProvider.java` (GitHub: FCL-Team/FoldCraftLauncher)
- BMCL: `src/core/version-manifest.js`, `src/core/installer.js` (GitHub: fft1145/BMCL)
- PCL-Proto: `crates/pcl-core/src/minecraft/sources.rs`

**Statutes and treaties**

- Copyright Law of the PRC, Article 10 (right of communication through information networks)
- SPC Interpretation, Fa Shi [2012] No. 20, Article 3
- Civil Code of the PRC, Articles 1195, 1197
- Regulations on the Protection of the Right of Communication through Information Networks, Article 22
- Berne Convention, Article 8
- WIPO Copyright Treaty, Article 8
- 17 U.S.C. §512(c)
- Directive 2001/29/EC, Article 3

**Case law**

- Perfect 10, Inc. v. Amazon.com, Inc., 508 F.3d 1146 (9th Cir. 2007)
- Sony Corp. of America v. Universal City Studios, Inc., 464 U.S. 417 (1984)
- MGM Studios Inc. v. Grokster, Ltd., 545 U.S. 913 (2005)
- CJEU, Svensson, C-466/12
- CJEU, GS Media, C-160/15

**Platform terms**

- Minecraft EULA: `https://www.minecraft.net/en-us/eula`
- Minecraft Usage Guidelines: `https://www.minecraft.net/en-us/usage-guidelines`
- BMCLAPI mirror: `https://bmclapi2.bangbang93.com`

> Disclaimer: this document is a technical review of public source code and public terms. It is not legal advice. For any actual dispute, rely on qualified counsel and effective judgments.
