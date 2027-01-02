// Zero-click spec protocol: deterministic classifiers and invisible notes.
import { clipText } from './prompts.js'
import { detectDomain, profileHint } from './profile.js'
import { routeSkills } from './skills.js'
import { alwaysOnText, seedTree } from './rsi/surface.js'
import { MULTI_LANGS, foldText, foldZh } from './languages.js'

const PURE_ACK = /^(?:你好|您好|嗨|hi|hello|hey|在吗|在不在|嗯+|哦+|好+|好的|好滴|好嘞|行吧|好吧|可以|行|对|是|不是|谢谢|多谢|感谢|收到|知道了|明白了|懂了|了解|辛苦了|没事|没问题|ok|okay|okk|okok|continue|继续|接着|下一个|等等|稍等)[!！。.?？~～\s]*$/i
const SMALL_TALK = /^(?:(?:今天|现在)?(?:好|很|太)?(?:累|困|饿|无聊|开心|难过|烦|郁闷|爽|冷|热|忙|闲|高兴|伤心|头疼|舒服|不舒服)(?:了|啊|呀|哦|呢|吧|啦|哈|嘛|[，,。.！!~～\s])*)$/
const REQUEST_INTENT = /(帮我|帮忙|帮个忙|帮我个忙|劳驾|劳烦|有劳|麻烦(?:你|您|帮我|帮忙|把)?|请(?:你|您)?(?:帮|看|查|解释|分析|整理|写|做|改|修|给|生成|设计|实现|优化|对比|总结|翻译|创建|搭建|制作|安装|配置|部署|测试|修复|检查|把|弄|搞|补|替换|调整|改进|处理|解决|说明|介绍|列出|给出|找|转换|转成|做成)|能不能帮|能不能帮我|能不能帮忙|可不可以帮|可不可以帮我|可以帮|可以帮我|可以帮忙|能否帮|能否帮我|可否帮我|能否|可不可以|能不能|给我|替我|帮我把|帮忙把|我想做|我想写|我想改|我想让|我想请|我想把|我想要|想要你|需要你|我需要|我需要一个|我要一个|我要|我要做|我还想|我想再|我希望|我希望你|希望帮我|你来帮我|你来把|你来|求助|请教|教我|指导我|请帮忙|请你帮|有没有办法|有什么办法|怎么才能|如何才能|你想办法)/i
const TASK_VERB = /(做|写|改|修|实现|生成|设计|整理|优化|部署|测试|分析|对比|总结|翻译|重构|检查|创建|搭建|制作|安装|配置|删除|加上|去掉|拆分|合并|调研|研究|排查|修复|编写|开发|添加|移除|替换|升级|迁移|导出|导入|清理|画|拍|剪辑|解释|推荐|查|看|调整|改进|改写|补全|补充|接入|接上|封装|复现|美化|统一|规范|梳理|定位|转换|转成|统计|汇总|抓取|采集|同步|备份|恢复|联调|压测|监控|告警|验证|核对|列出|标记|分组|排序|过滤|格式化|解析|编码|解码|提交|拉取|发布|回滚|适配|支持|完善|降级|移动|复制|抽取|检索|查找|换成|改成|做成|处理|解决|拆开|删掉|审查|审阅|评审|起草|撰写|排版|润色|校对|录制|裁剪|压缩|解压|打包|扫描|提取|对接|提速|加速|改版|重做|重写|重命名|改名|筛选|调|调一下|调到|调成|查一下|看一下|找一下|写一下|改一下|修一下|弄一下|搞一下|处理一下|排查一下|确认一下|补充一下|整理一下|优化一下|简化一下|补上|补齐|写个|做个|弄个|搞个|调下|测下|看下|查下|改下|安装好|更新下|换个|加个|删个|改个|介绍|讲解|评估|比较|推荐|建议|搞|弄|整|来|跑|跑通|跑起来|运行|启动|上线|截图|演示|配|对接|修正|改好|修好|来份|出一份|写一份|做一份|生成一份|检查一下|写清|补全一下|清理一下|梳理一下|重写一下|重构一下|加|改改|优化下|完善下|看看|检查下)/i
const TASK_OBJECT = /(工具|功能|脚本|页面|组件|程序|项目|应用|系统|插件|代码|文件|方案|计划|文档|报告|接口|服务|机器人|爬虫|模块|函数|测试|配置|界面|设计|任务|流程|清单|作业|笔记|视频|图片|照片|相册|海报|文案|文章|表格|数据|网站|后端|前端|客户端|数据库|仓库|游戏|技能|命令|指令|环境|部署|目录|记录本|笔记本|登录页|登录页面|登入页|登入页面|注册页|注册页面|小工具|网页|后台|管理后台|首页|主页|表单|列表|看板|面板|仪表盘|报表|图表|流程图|思维导图|日历|日程|待办|提醒|记账|记账本|小程序|APK|安装包|发布包|版本|分支|数据表|接口文档|设计稿|原型|小游戏|环境变量|流水线|工作流|压缩包|日志|报错信息|测试用例|需求|需求文档|说明|说明书|教程|指南|手册|规则|提示词|标题|名字|名称|封面|字幕|配音|配乐|短片|Logo|图标|样式|主题|模板|框架|组件库|命令行|CLI|SDK|API|README|配置项|文件夹|备份|快照|镜像|容器|服务器|端口|域名|证书|密钥|账号|权限|登录|注册|bug|报错|错误|错误信息|异常信息|异常|接口报错|样式表|页面样式|界面样式|用户需求|产品需求|计划书|方案书|待办清单|待办事项|用例|自动化脚本|安装脚本|部署脚本|构建脚本|发布流程|版本号|更新日志|changelog|demo|示例|小应用|网页应用|桌面应用|桌面工具|手机应用|安卓应用|iOS\s?应用|命令行工具|命令行程序|数据库表|配置文件|脚本文件|功能模块|新功能|旧功能|小功能|功能点|支付|计费|权限|导航栏|侧边栏|底部栏|按钮|输入框|弹窗|提示框|列表页|详情页|任务板|任务清单|甘特图|问题|总结|小结|摘要|大纲|提纲|要点|草稿|初稿|终稿|段落|句子|话|文本|文字|内容|注释|备注|说明文字|性能|速度|加载速度|响应速度|体验|交互|内存|体积|启动速度|包体积|性能问题|代码注释)/i
const DIRECT_START = /^(?:请(?:把|你|帮我|帮忙)?|帮我|帮忙|帮忙把|麻烦(?:你|把|帮我)?|劳驾|劳烦|你来把|你来帮我|你来|给我把|替我|给我|给|把|将|做|写|改|修|实现|生成|设计|整理|优化|部署|测试|分析|对比|总结|翻译|重构|检查|创建|搭建|制作|安装|配置|删除|加上|去掉|拆分|合并|调研|研究|排查|修复|编写|开发|添加|移除|替换|升级|迁移|导出|导入|清理|画|拍|剪辑|调整|改进|改写|补全|补充|接入|封装|复现|美化|统一|规范|梳理|定位|转换|统计|汇总|抓取|采集|同步|备份|恢复|联调|压测|监控|验证|核对|格式化|解析|发布|回滚|适配|完善|降级|移动|复制|抽取|检索|查找|重写|重做|重命名|改名|排版|润色|校对|录制|打包|扫描|提取|对接|提速|加速|推荐|介绍|解释|说明|列出|评估|比较|讲解|搞|弄|整|来|跑|启动|上线|截图|演示|配|对接|联调|调|测|写个|做个|加个|删个|换个|改个|安装好|更新下|修正|改好|修好|检查一下|确认一下)/i
const ZH_HOWTO = /(?:怎么|如何|怎样|咋)(?:才能|才可以|才|能|可以)?(?:去)?(?:做|写|改|修|实现|生成|设计|创建|搭建|制作|安装|配置|部署|测试|修复|优化|处理|解决|开始|接入|弄|搞|跑起来|启动|调整|连接|查看|调试|改好|修好|重构|重写|拆分|合并|清理|整理|梳理|分析|对比|总结|解释|推荐|排查|定位|改进|完善)/i
const PROBLEM_CUES = /(打不开|用不了|不能用|没法用|无法使用|崩溃|闪退|卡死|卡住|白屏|黑屏|没反应|没生效|不生效|报错|出错|出错了|坏了|坏掉|异常|跑不起来|无法启动|启动失败|加载失败|显示异常|样式错乱|有问题|不对|不行|失败|没成功|连接失败|超时|丢数据|数据丢失|\bbroken\b|\bcrashes?\b|\bcrashed\b|\bfails?\b|\bfailed\b|\bfailing\b|\bdoesn'?t work\b|\bdoes not work\b|\bnot working\b|\berror\b|\berrors\b|\bexception\b|\bbug\b|\bbugs\b|\bissue\b|\bissues\b|\bproblem\b|\bstuck\b|\bmissing\b|\bblank\b|\bwhite screen\b|\bwon'?t (?:start|load|open|work|run)\b|\bcan'?t (?:open|use|start|load|run|find)\b|\bfreezes?\b|\bfrozen\b|\bdoesn'?t load\b|\bnot loading\b|\bthrows? an? error\b|\bkeeps? failing\b|\bstill broken\b|\btimed? out\b|\bdata loss\b)/i

const TOPIC_SWITCH = /(?:^|[，。！？,.!?\s])(?:算了|换个话题|换个任务|换一个|换件事|换个事情|新任务|另一个任务|重新开始|重新来一个|重开一个|放弃这个|不做了|不说这个了|先不管这个|取消这个任务|说点别的|别说这个了|不谈这个|不聊这个|别聊这个了|不说这个|先不想这个)(?=$|[，。！？,.!?\s])|(?:^|[，。！？,.!?\s])另外[，,：:\s]*(?:帮我|请|做|写|实现|生成|设计|开发|新建)/i
const EN_REQUEST_INTENT = /\b(?:please|kindly|can you|could you|would you|will you|can you please|could you please|would you please|help me|help us|help me out|help us out|help me with|help us with|i want(?: you)? to|i need(?: you)? to|i'd like(?: you)? to|i would like(?: you)? to|we need to|we want to|let's|let us|go ahead and|do me a favor|give me|give me a hand|give us a hand|make me|build me|write me|create me|fix me|show me|i want|i need|i'd like|i would like|i was wondering if you could|i was wondering if you can|wondering if you could|any chance|do you mind|would you mind|mind helping|can you help me with|can you give me|i could use|we could use|i'm looking for|i am looking for|i need someone to|i want someone to|can someone|could someone|would someone|anyone know how to|do you know how to|are you able to|would you be able to|assist me with|i need help with|i need help to|i want help with)\b/i
const EN_WEAK_INTENT = /\b(?:how to|how do i|how can i|how should i|how would i|how do we|how can we|how should we|what's the best way to|what is the best way to|is there a way to|is there any way|any way to|could you possibly|can you possibly|would it be possible|is it possible to|can we|could we|should we|shall we|maybe we could|maybe we should|we should|we could|we might|time to|it's time to|lets|let's|i'd appreciate it if|i would appreciate it if|i'd love it if|i would love it if|i was wondering if|i was wondering whether|wondering if)\b/i
const EN_TASK_VERB = /\b(?:build|building|make|making|create|creating|write|writing|fix|fixing|repair|repairing|implement|implementing|generate|generating|design|designing|organize|organise|organizing|organising|optimize|optimise|optimizing|optimising|deploy|deploying|test|testing|analyze|analyse|analyzing|analysing|compare|comparing|summarize|summarise|summarizing|summarising|translate|translating|refactor|refactoring|check|checking|set up|setup|install|installing|configure|configuring|delete|deleting|remove|removing|add|adding|update|updating|replace|replacing|upgrade|upgrading|migrate|migrating|export|exporting|import|importing|clean|clean up|cleaning|draw|drawing|edit|editing|explain|explaining|recommend|recommending|research|researching|investigate|investigating|debug|debugging|split|splitting|merge|merging|rewrite|rewriting|develop|developing|improve|improving|review|reviewing|audit|auditing|draft|drafting|compose|composing|prepare|preparing|convert|converting|parse|parsing|scrape|scraping|crawl|crawling|monitor|monitoring|automate|automating|document|documenting|benchmark|benchmarking|rename|renaming|move|moving|copy|copying|extract|extracting|simplify|simplifying|extend|extending|integrate|integrating|port|porting|package|packaging|publish|publishing|release|releasing|bootstrap|scaffold|spin up|wire up|hook up|annotate|validate|validating|verify|verifying|profile|instrument|mock|seed|reset|restore|backup|sync|polish|proofread|rephrase|format|formatting|lint|run|running|show|showing|list|listing|find|finding|search|searching|look into|look at|take a look|have a look|check out|look up|lookup|dig into|figure out|work on|handle|handling|address|resolve|resolving|tweak|adjust|adjusting|change|changing|modify|modifying|patch|patching|drop|cut|silence|suppress|wire|connect|connecting|uninstall|enable|disable|turn on|turn off|hide|swap|sort|sorting|filter|filtering|group|grouping|map|render|rendering|style|theme|localize|localise|describe|describing|suggest|suggesting|list out|locate|diagnose|diagnosing|trace|tracing|evaluate|evaluating|assess|assessing|try out|experiment|prototype|iterate|refine|tune|benchmark|measure|measure out|troubleshoot|troubleshooting|inspect|inspecting|read|reading|summarize into|break down|break into|set|turn into|turn to|move to|shift to|split into|combine into|rework|reworking|revamp|overhaul|redesign|reorganize|reorganise|rearrange|reorder|relocate|dedupe|deduplicate|sanitize|escape|encode|decode|serialize|deserialize|encrypt|decrypt|hash|sign|authenticate|authorize|paginate|virtualize|prefetch|bundle|minify|compress|archive|unarchive|unzip|zip|decompress|mount|unmount|link|unlink|symlink|watch|poll|retry|cache|preload|warm up|collect|collecting|track|tracking|visualize|chart|plot|animate|wire|hook|link|connect)\b/i
const EN_TASK_OBJECT = /\b(?:app|application|tool|utility|script|page|webpage|homepage|component|widget|program|project|system|plugin|extension|addon|code|file|plan|report|api|service|microservice|bot|crawler|scraper|module|function|class|test|tests|suite|config|configuration|interface|design|task|tasks|workflow|checklist|note|notes|video|image|images|photo|photos|picture|album|poster|article|blog|blog post|essay|email|letter|summary|translation|table|spreadsheet|sheet|data|dataset|website|site|portal|landing page|frontend|backend|front page|client|server|database|repo|repository|game|skill|command|environment|directory|folder|bug|bugs|error|errors|issue|issues|feature|features|dashboard|endpoint|route|query|login|signup|sign up|library|package|document|doc|docs|readme|guide|tutorial|manual|pipeline|ui|cli|sdk|theme|stylesheet|template|theme|icon|logo|banner|thumbnail|cover|screen|view|layout|form|input|search|filter|sort|pagination|auth|authentication|authorization|permissions|role|session|cache|notification|alert|payment|checkout|cart|order|invoice|profile|settings|preferences|calendar|reminder|timer|tracker|logger|board|kanban|schedule|queue|worker|job|cron job|daemon|gateway|router|proxy|driver|kernel|manifest|lockfile|license|notice|wiki|faq|changelog|roadmap|budget|expense|journal|diary|planner|shopping list|resume|cv|cover letter|portfolio|pitch deck|proposal|contract|policy|procedure|sop|integration|wrapper|adapter|connector|boilerplate|prototype|mvp|demo|example|sample|course|lesson|exercise|homework|assignment|puzzle|arcade|chat|messenger|map|chart|graph|diagram|slide|slides|presentation|podcast|audio|music|voice|prompt|embedding|vector|graph|chatbot|assistant|scheduler|desktop app|mobile app|web app|webapp|web application|todo app|todo list|todo|cli tool|api client|ci|cd|deployment|release|version|ticket|feedback|survey|quiz|calculator|converter|validator|formatter|linter|parser|compiler|interpreter|runtime|engine|dark mode|light mode|mode|toggle|switch|button|dropdown|select|modal|popup|dialog|sidebar|navbar|navigation|nav bar|header|footer|menu|tab|tabs|tooltip|badge|card|list|grid|carousel|spinner|loader|toast|snackbar|popover|accordion|wizard|avatar|thumbnail|cover image|screenshot|screenshots|background|color|colour|palette|font|typography|spacing|padding|margin|border|shadow|animation|transition|responsive layout|mobile layout|desktop layout|page layout|home page|login page|signup page|register page|settings page|profile page|admin page|error page|404 page|checkout page|product page|detail page|list page|search page|search bar|search box|filter bar|sort order|page size|documentation|doc string|comment|comments|code comment|logging|log|logs|metric|metrics|alert rule|dashboard panel|health check|test case|test cases|unit test|integration test|e2e test|test data|fixture|mock|stub|seed data|migration|schema|index|foreign key|sql query|api endpoint|rest endpoint|graphql|request|response|payload|field|input field|text field|form field|field validation|validation|error message|error handling|exception handler|timeout|retry logic|rate limit|session token|cookie|env var|environment variable|build script|deploy script|release script|ci pipeline|github action|workflow file|dockerfile|docker compose|container|release note|changelog entry|version bump|branch|commit|pull request|pr|bug report|stack trace|log line|demo video|how-to|faq page|wiki page|notion page|figma|wireframe|mockup|storyboard|prompt template|system prompt|agent|mcp server|mcp tool|dsh plugin|dsh skill|plugin.json|package.json|readme file|license file|config file|settings file|dotenv|env file)\b/i
const EN_DIRECT_START = /^(?:please\s+|kindly\s+|can you\s+|could you\s+|would you\s+|will you\s+|help me\s+|help us\s+|i want you to\s+|i need you to\s+|i'd like to\s+|i would like to\s+|let's\s+|let us\s+|show me\s+|give me\s+|make me\s+|build me\s+|write me\s+|create me\s+|fix me\s+)?(?:build|make|create|write|fix|repair|implement|generate|design|organize|organise|optimize|optimise|deploy|test|analyze|analyse|compare|summarize|summarise|translate|refactor|check|set up|setup|install|configure|delete|remove|add|update|replace|upgrade|migrate|export|import|clean|clean up|draw|edit|explain|recommend|research|investigate|debug|split|merge|rewrite|develop|improve|review|audit|draft|compose|prepare|convert|parse|scrape|crawl|monitor|automate|document|benchmark|rename|move|copy|extract|simplify|extend|integrate|port|package|publish|release|bootstrap|scaffold|spin up|wire up|hook up|annotate|validate|verify|profile|instrument|mock|seed|reset|restore|backup|sync|polish|proofread|rephrase|format|lint|run|show|list|find|search|look into|look at|take a look|have a look|check out|look up|lookup|dig into|figure out|work on|handle|address|resolve|tweak|adjust|change|modify|patch|drop|cut|silence|suppress|wire|connect|uninstall|enable|disable|turn on|turn off|hide|swap|sort|filter|group|map|render|style|theme|localize|localise|describe|suggest|propose|plan|outline|sketch|brainstorm|evaluate|assess|diagnose|troubleshoot|inspect|read|write up|draft up|turn into|turn to|move to|shift to|split into|combine into|rework|revamp|overhaul|redesign|reorganize|reorganise|rearrange|reorder|relocate|dedupe|deduplicate|sanitize|escape|encode|decode|serialize|deserialize|encrypt|decrypt|hash|sign|authenticate|authorize|paginate|virtualize|prefetch|bundle|minify|compress|archive|unarchive|unzip|zip|decompress|mount|unmount|link|unlink|symlink|watch|poll|retry|cache|preload|warm up|collect|track|visualize|chart|plot|animate|wire|hook|connect)\b/i
const EN_SMALL_TALK = /^(?:hi|hello|hey|thanks|thank you|good morning|good night|good evening|good afternoon|how are you|how's it going|i'm (?:fine|ok|okay|good|tired|bored|hungry|happy|sad|busy)|i am (?:fine|ok|okay|good|tired|bored|hungry|happy|sad|busy)|i feel (?:tired|bored|hungry|happy|sad|busy)|feeling (?:tired|bored|hungry|happy|sad)|it's (?:great|nice|fine|cold|hot))[!?.,~\s]*$/i
const EN_TOPIC_SWITCH = /(?:^|[,.!?\s])(?:never mind|nevermind|forget it|forget that|drop that|scrap that|scrap this|change (?:the )?topic|different topic|new task|another task|new project|another project|start over|start again|switch to (?:a )?new task|let's start over|lets start over)(?=$|[,.!?\s])/i

function ackInAnyLanguage(t, zt = t) {
  if (PURE_ACK.test(zt)) return true
  for (const lex of MULTI_LANGS) {
    if (lex.ack && lex.ack.test(foldText(t, lex.fold))) return true
  }
  return false
}

function matchesZhOrEnTask(t) {
  const hasIntent = REQUEST_INTENT.test(t) || ZH_HOWTO.test(t) || EN_REQUEST_INTENT.test(t)
  const hasWeak = EN_WEAK_INTENT.test(t)
  const hasVerb = TASK_VERB.test(t) || EN_TASK_VERB.test(t)
  const hasObject = TASK_OBJECT.test(t) || EN_TASK_OBJECT.test(t)
  if (!hasObject) return false
  // A request word plus a task object is enough for phrases like
  // "I want a todo app" / "我想要一个记账工具" that carry no explicit verb.
  if (hasIntent) return true
  if (hasWeak && hasVerb) return true
  // Bug reports such as "the login page is broken" or "登录页打不开了".
  if (PROBLEM_CUES.test(t)) return true
  const direct = DIRECT_START.test(t) || EN_DIRECT_START.test(t)
  return direct && hasVerb
}

function matchesOtherLanguageTask(t) {
  for (const lex of MULTI_LANGS) {
    const x = foldText(t, lex.fold)
    const hasVerb = lex.verbs.test(x) || EN_TASK_VERB.test(x)
    const hasObject = lex.objects.test(x) || EN_TASK_OBJECT.test(x)
    if (!hasObject) continue
    if (lex.intent.test(x) || EN_REQUEST_INTENT.test(x)) return true
    if (lex.weak && lex.weak.test(x) && hasVerb) return true
    if (lex.problem && lex.problem.test(x)) return true
    const direct = (lex.direct && lex.direct.test(x)) || EN_DIRECT_START.test(x)
    if (direct && hasVerb) return true
  }
  return false
}

export function looksLikeSpec(text) {
  const t = String(text ?? '').trim()
  if (t.length < 2) return false
  const zt = foldZh(t)
  if (ackInAnyLanguage(t, zt)) return false
  if (SMALL_TALK.test(zt)) return false
  if (EN_SMALL_TALK.test(zt)) return false
  if (matchesZhOrEnTask(zt)) return true
  return matchesOtherLanguageTask(t)
}

const NEGATIVE = /(不对|错了|不是这个意思|不是我要的|重做|重来|重新做|还是不行|不行|有问题|没做好|做错了|失败了|不满意|不好用|没用|不好|难看|难用|不要这样|别这样|没生效|没反应|还是报错|报错了|又报错|崩溃|闪退|卡死|卡住|白屏|黑屏|跑不起来|打不开|用不了|不工作|不好使|没解决|没修好|没完成|缺东西|漏了|太差|差劲|垃圾|丑|反了|搞错了|不对头|还是老样子|没有变化|改坏了|越来越差|不行啊|为什么还是|不对啊|不能用|一直失败|根本不行|没法用|\bwrong\b|\bincorrect\b|\bredo\b|\btry again\b|\bnot what i\b|\bnot great\b|\bnot good\b|\bdoesn'?t work\b|\bdoes not work\b|\bbroken\b|\bnot working\b|\bdidn'?t work\b|\bdid not work\b|\bstill broken\b|\bnot fixed\b|\bdidn'?t fix\b|\bdid not fix\b|\bno effect\b|\bdidn'?t help\b|\bdid not help\b|\bnot enough\b|\bworse\b|\bfailed\b|\bfails\b|\bfailing\b|\bcrashed\b|\bcrashes\b|\bnot right\b|\bnot solved\b|\bstill failing\b|\bstill not working\b|\bsame problem\b|\bthat'?s wrong\b|\bthat is wrong\b|\bisn'?t right\b|\bis not right\b|\buseless\b|\bdoesn'?t make sense\b|\bdidn'?t ask for\b|\bstill errors?\b|\bthrows? an? error\b)/i
const POSITIVE = /(?:^|[^A-Za-z])(?:works|thanks|great|perfect|looks good|nice|awesome|amazing|excellent|solved|fixed|it works|working now|well done|good job|great job|love it|brilliant|superb|wonderful|appreciate it|much appreciated|that's it|exactly)(?![A-Za-z])|谢谢|多谢|感谢|可以了|好了|不错|没问题|太好了|对了|就这样|挺好|满意|很棒|厉害|搞定|解决了|修复了|成功了|通过了|正常了|生效了|好使了|能用了|完美|赞|漂亮|给力|到位|很好|行吧|辛苦了|成了|可以用了|有效/i

function multiRegexTest(key, text) {
  for (const lex of MULTI_LANGS) {
    const re = lex[key]
    if (re && re.test(foldText(text, lex.fold))) return true
  }
  return false
}

export function isTopicSwitch(text) {
  const t = String(text ?? '').trim()
  const zt = foldZh(t)
  if (TOPIC_SWITCH.test(zt) || EN_TOPIC_SWITCH.test(zt)) return true
  return multiRegexTest('topic', t)
}

export function isClarifyExit(text) {
  return isTopicSwitch(text)
}

export function inferSentiment(text) {
  const t = String(text ?? '').trim()
  if (!t) return 'neutral'
  const zt = foldZh(t)
  if (NEGATIVE.test(zt) || multiRegexTest('negative', t)) return 'negative'
  if (POSITIVE.test(zt) || multiRegexTest('positive', t)) return 'positive'
  return 'neutral'
}

function criteriaLines(spec, zh = true) {
  return (spec?.criteria || [])
    .slice(0, 4)
    .map((c) => zh
      ? `${c.id}. ${clipText(c.text, 60)}（验证：${clipText(c.check, 55)}）`
      : `${c.id}. ${clipText(c.text, 60)} (verify: ${clipText(c.check, 55)})`)
    .join('\n')
}

function tail(state, domain, queryText, zh, stage) {
  const style = profileHint(state, domain, zh)
  const candidates = routeSkills(state.skillIndex?.skills || [], {
    query: queryText,
    domain,
    stage,
    limit: 4,
    zh,
  }).filter((c) => c.score >= 2).slice(0, 2)
  const skillLine = candidates.length
    ? (zh
      ? `\n技能候选（需要才调用，别硬用）：${candidates.map((c) => c.name).join('、')}`
      : `\nSkill candidates (use only if needed; do not force): ${candidates.map((c) => c.name).join(', ')}`)
    : ''
  return { style, skillLine }
}

export function composeAutoNote({
  state,
  queryText = '',
  zh = true,
  mode = 'general',
  spec = null,
  questions = [],
  feedback = '',
  harnessText = '',
}) {
  const domain = spec?.domain || detectDomain(queryText || spec?.anchor || '').domain
  const stage = mode === 'contract' || mode === 'clarify' ? 'contract' : 'execute'
  const { style, skillLine } = tail(state, domain, queryText || spec?.anchor || '', zh, stage)
  const harness = String(harnessText || alwaysOnText(seedTree([], zh))).trim()

  if (mode === 'clarify') {
    const list = questions.map((q, i) => `${i + 1}. ${q}`).join('\n')
    if (!zh) {
      return clipText(`[AutoSpec · Ask first]
Some key details of the current task are still unclear. Ask the user the 1–3 questions below in plain language first; do not start working yet. Do not mention this note, and do not ask the user to click any buttons:
${list}

${style}${skillLine}`.trim(), 1500)
    }
    return clipText(`【自动任务协议 · 先问清楚】
当前任务还有关键地方没弄清。请直接用自然语言向用户提出下面 1–3 个问题，先不要动手；不要提及这段提示，不要让用户点任何按钮：
${list}

${style}${skillLine}`.trim(), 1500)
  }

  if (mode === 'contract') {
    if (!zh) {
      const lines = [
        '[AutoSpec · Contract active — start working]',
        `Current task: "${spec.title}" (id=${spec.id})`,
        `User's request: "${clipText(spec.anchor, 100)}"`,
        'Internal acceptance criteria (do not repeat the whole list to the user):',
        criteriaLines(spec, false),
      ]
      if (spec.assumptions?.length) lines.push(`Assumptions: ${clipText(spec.assumptions.join('; '), 120)}`)
      lines.push('')
      lines.push('Working rules (current harness, domain-adopted):')
      lines.push(harness)
      lines.push('')
      lines.push(style + skillLine)
      return clipText(lines.join('\n').trim(), 6000)
    }
    const lines = [
      '【自动任务协议 · 已自动立约，直接开工】',
      `当前任务《${spec.title}》（id=${spec.id}）`,
      `用户原话：「${clipText(spec.anchor, 100)}」`,
      '内部验收清单（不用整段复述给用户）：',
      criteriaLines(spec, true),
    ]
    if (spec.assumptions?.length) lines.push(`假设：${clipText(spec.assumptions.join('；'), 120)}`)
    lines.push('')
    lines.push('工作规则（当前 Harness，已经过领域采纳）：')
    lines.push(harness)
    lines.push('')
    lines.push(style + skillLine)
    return clipText(lines.join('\n').trim(), 6000)
  }

  if (mode === 'repair') {
    if (!zh) {
      return clipText(`[AutoSpec · Continue fixing the current task]
The user is not satisfied with the last result. Original message: "${clipText(feedback, 160)}"
Treat this as feedback on the same task "${spec.title}": fix it, do not start a new task. Ask briefly if a key point is unclear.
Acceptance criteria:
${criteriaLines(spec, false)}

Working rules (current harness):
${harness}

${style}${skillLine}`.trim(), 6000)
    }
    return clipText(`【自动任务协议 · 继续修复当前任务】
用户对上一轮结果不满意，原话：「${clipText(feedback, 160)}」
请把这句话当作对同一个任务《${spec.title}》的反馈继续修复，不要当成新任务。拿不准的关键点先简短问用户。
验收清单：
${criteriaLines(spec, true)}

工作规则（当前 Harness）：
${harness}

${style}${skillLine}`.trim(), 6000)
  }

  const parts = []
  if (style) parts.push(style)
  if (skillLine.trim()) parts.push(skillLine.trim())
  return parts.length ? clipText(parts.join('\n'), 600) : null
}
