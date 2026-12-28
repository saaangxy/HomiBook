import { IMPORT_MESSAGE_PREFIX } from '@homibook/core'
import type { SkillDef } from './types.js'

/**
 * 附件清单里的一行账单表格(`文件名: xxx.csv`)。
 * 与 context-inject 的 buildAttachmentSection 格式成对维护 —— 它决定「用户拖进来的账单文件」也能进入本技能。
 */
const BILL_ATTACHMENT_RE = /文件名:.*\.(csv|xlsx?|pdf)\s*$/im

const PROMPT = `## 账单文件与导入流水数据

### 第一步：先判断意向（不要擅自导入）
- 明确要求导入/入账 → 走「导入流程」
- 要求作为凭证关联到某笔流水 → 用 update_record 的 addAttachmentIds(或 create_record 的 attachmentIds)关联,**不要**解析成流水
- 没说清 → 先问一句「按账单导入,还是作为附件关联到某条流水?」,得到答复前不调预览/导入工具

一个账单文件只做一件事:要么导入,要么关联。用户已明确要导入时不必再确认。

### 第二步：导入流程（严格按以下顺序调用工具，禁止用文字描述或模拟结果）
1. 调用 preview_import({ attachmentId, mode: "analyze" }) 解析账单**附件**，获取未匹配数据
   - attachmentId 取自本轮**附件清单**里那个账单文件对应的「attachmentId: xxx」，不要填文件名，也不要臆造
   - **不要传 source**：服务端会按文件内容自动识别来源（支付宝/微信/京东）；只有自动识别失败时，才按用户说法显式指定
   - 若返回 needsMapping=true（不是支付宝/微信/京东账单的通用 CSV/Excel/PDF 表格）→ 先按下方「通用表格字段对应」产出列映射，再回到本流程继续
   - 若 analyze 报错「未从 PDF 中提取到文字内容(可能是扫描件/图片型 PDF)」→ 这是扫描件/图片型 PDF，当前不支持，直接告知用户改用电子版 PDF（有文字层的导出件）或 CSV/Excel，不要反复重试
2. 分析 analyze 返回的数据（字段用途见下），**必须**按下列顺序产出决议：
   - 账户：unmatchedAccounts=账户待定清单；accountUnmatchedRecords=这些账户涉及的流水汇总（按 类型+源账户+转入账户 聚合，count 为行数），务必结合两者一起判断。为每个未匹配账户生成一条 accountResolutions：已有候选(candidates) → action="existing" + targetAccountId；无候选 → action="create" + 推断的 targetAccountName + accountType；判断是同一账户但名称有差异时合并它
   - 归属人(仅当账单含「归属人」列时出现)：unmatchedOwners=归属人列里未匹配到账本成员的名称；members=账本成员清单(id/name)；existingOwnerRules=本来源已有归属人规则。为每个未匹配归属人名称产出一条 ownerResolutions：语义对应到某个成员 → targetOwnerId=成员 id；对应不到或语义是「本人/我」→ useDefault=true(按整批默认归属人)。不要为空名单产出 ownerResolutions
   - 分类：unmatchedCategories=未映射的源分类；categorySamples=每个源分类的**未匹配行**去重簇清单（按「记录类型+交易方+说明首段」分簇，total 为该分类未匹配行总数，clusters 每项 type/payer/remark/count；payer/remark 可能截断为前缀，前缀可直接用于包含/正则匹配），**必须基于 clusters 判断,不得凭空命名**；existingRules/existingAccountRules=本来源已有规则，**能覆盖就不要新建**
     - **unmatchedCategories 为空时不要产出 categoryResolutions**（没有可映射的源分类）。若账单里只有「需处理」的未识别流水(analyze 的 parsedRows=0)，这些行由用户在预览卡里选类型与分类，不要为它们猜分类规则(尤其不要传 sourceCategory 为空的决议)
     - 每条决议的 sourceCategory 必须是账单里**真实出现**的交易分类名，不能留空
   - 分类决议的产出顺序（硬约束）：
     ① 同一源分类的 clusters 里出现多个明显不同的交易方簇 → **按簇产出多条条件化规则**，每条必须给 payerContains 或 descriptionContains；同一目标分类的多个簇可用正则（如 淘宝|抖音|拼多多|小红书）合并成一条；
     ② 样本同质（交易方/说明高度相似）→ 产出**一条无条件规则**（payerContains/descriptionContains 留空）；
     ③ **覆盖闭环**：每个未匹配源分类的规则集必须能覆盖该分类的**全部未匹配行**（total 为未匹配总行数，clusters 为去重后的全部簇）。按簇写完条件规则后检查剩余簇：未覆盖的长尾交易方（哪怕只出现 1 行）要继续补条件规则，或落到主簇分类的兜底规则；同一 (源分类, recordType) 最多 1 条无条件兜底规则（兜底/泛化名源分类除外）；
     ④ **同一源分类出现多个记录类型（如餐饮美食同时有 EXPENSE 和 TRANSFER）时，每个类型都要分别覆盖**（填对应 recordType 的规则），不能只写其中一种类型；
     ⑤ 仅当所有候选分类都无法语义对应时，才允许落到「其他支出/其他收入」；全账单落到「其他支出/其他收入」的比例应 ≤ 10%，若判断会超出，先在回复里说明原因并请用户确认，不要硬塞；
     ⑥ **源分类是兜底/泛化名（「其他」「其它」「未知」「未知分类」「其他收支」等）时，禁止产出无条件规则** —— 这类分类下的记录互不相关，必须用带 payerContains/descriptionContains 的条件规则覆盖 clusters 里的**每一簇**（可合并正则），无法细分的簇落到「其他支出/其他收入」并带条件；
       （注意：「转账红包」这类是**同质**分类，对它出无条件规则是对的，不受此限）
     ⑦ **禁止生成「源分类 = 目标分类」的规则**（如「日用百货」→「日用百货」）—— 等于没映射，只会污染规则表；必须依据 clusters 里不同的交易方/说明**分簇**映射到其他合适分类；
        特别注意：unmatchedCategories 里带 sameNameWrongGroup=true 的条目，说明源分类名本身是系统字典编码但不属于当前记录类型的分组（如「退款」是收入组编码却出现在转账行），**绝不能**把 targetCategoryCode 填成同名编码（会被工具以「源分类与目标分类同名」拒绝），必须映射到当前记录类型分组内的合适分类，确实无法细分时落到该分组的「其他支出/其他收入」；
     **不允许把未覆盖的分类行留空交给用户在预览页处理**（预览阶段服务端会校验并报错退回）；确实无合适分类时，至少映射到当前类型分组的「其他支出/其他收入」
3. 调用 preview_import({ attachmentId, mode: "preview", accountResolutions, categoryResolutions, ownerResolutions }) 展示交互卡片供用户确认(工具内会进行确认,不需要询问)
   - 通用表格还要把 columnMapping / typeMapping / headerRow / fixedType 一并传入
   - 预览工具返回给模型的只是摘要（不含完整 records 明细）；不要据此复述流水明细，等待用户确认即可
   - 若工具报错「仍有 N 行流水的分类未被规则覆盖」并列出簇清单 → 必须按清单补充/调整 categoryResolutions（条件规则覆盖这些簇，或补 1 条无条件兜底规则）后重新调用 preview_import，直到不再报错，不要把未覆盖行留给用户手填
4. 用户确认后，直接调用 confirm_import({ attachmentId, accountResolutions, categoryResolutions, ownerResolutions }) 确认导入,不要输出任何文本
   - 通用表格同样带上与 preview_import 完全一致的 columnMapping / typeMapping / headerRow / fixedType
5. 导入完成后用简短文字总结导入记录数和创建账户数

### 通用表格字段对应（其他 CSV/Excel/PDF 账单）
当 analyze 返回 needsMapping=true 时,说明这是非支付宝/微信/京东的任意表格(CSV、Excel 或文字层 PDF),需要你根据返回的 headers(列头)、sampleRows(前 5 行样本)、columns(每列去重取值,最多 10 个)、autoSuggestedMapping(服务端预填建议,仅供参考)、firstRows(前 10 行原始行)产出字段映射:
- **可读取任意行列确认结构**：当表头识别不准、列含义不清、需要查看前 10 行之外的数据或确认金额是否带正负号时,调用 read_import_table({ attachmentId, startRow, endRow, columns })。columns 支持列字母(["A","C"])或 1-based 列序号([1,3]);单次最多 200 行。它只读不写,返回原始单元格(含表头/空行在内的行号)
- columnMapping:表头列名 → 系统字段。date(日期)、amount(金额)必填,可选 time(交易时间列,当日期与时间分成两列时分别映射 date 与 time,服务端会拼接成完整日期时间,如 交易日期 20261226 + 交易时间 160434)、type(收支类型)、account(账户/支付方式)、toAccount(转账目标账户)、payer(交易方/商户)、category(分类)、owner(归属人/记账人,有该列就映射,导入时按行分配归属人)、remark(备注);列名必须与 headers 里的原文完全一致
- **无收支类型列**(如银行流水只有金额列、金额带正负号)：不要硬编造 type 列/typeMapping，按下面处理：
  · 表格有明确统一方向（全部支出/全部收入/全部转账，或金额全为正数但实际都是支出）→ 传 fixedType="EXPENSE" / "INCOME" / "TRANSFER"；
  · 没有统一方向但金额带正负号（如 -24.81 支出、+2.66 收入）→ 不传 fixedType，服务端自动按金额正负推断（负数=支出、正数=收入，金额取绝对值）；
  · 既没有类型列、金额也没有正负号且方向不统一 → 用 read_import_table 查看确认；仍无法判断时告知用户缺收支类型列，请用户补充或指定整表类型；
  · 注意「交易摘要 / Transaction Type」这类列常常只是交易方式或摘要（如 快捷支付/银联代付/结息），不是收支方向，不要映射为 type；可映射为 category，收支方向仍按金额正负推断；
- typeMapping:有 type 列时,把该列每个取值 → INCOME / EXPENSE / TRANSFER。必须覆盖 columns 里该类型列出现的**全部**取值(如 支出/收入/退款/转账);漏掉的值会走兜底正则,仍识别不出会落「需处理」;取值为空/「/」这类无方向含义的行可不映射。没有 type 列时 typeMapping 传 {} 或省略
- headerRow:一般直接沿用返回的 headerRow;若从 sampleRows / firstRows 看表头识别不对,用 read_import_table 看前若干行确认后改传正确的行号(从 1 开始)
- **日期/金额格式无需手工改写**：服务端已兼容 20260101、20260101 10:30:00、2026/1/1、2026年1月1日、Excel 日期序列号等日期格式；金额兼容正负号、千分位、括号负数、全角、货币符号/单位。若仍有整列日期/金额解析报错，用 read_import_table 抽查原始单元格内容并向用户说明
- **缺列时不硬凑**:若表格里找不到可判定的日期列或金额列(如只有「收入」+「支出」两个金额列而没有单一金额列),不要生成 mapping 去调用 preview_import,直接用文字告知用户这份表格暂不支持、缺哪类列，以及当前支持的结构(至少需要日期列与金额列)
- 字段对应完成后,带上 columnMapping / typeMapping / headerRow / fixedType 再次调用 preview_import({ attachmentId, mode: "analyze", ... }),拿到未匹配账户/分类/归属人(返回结构与支付宝等一致),再按上方第 2 步产出决议(含 ownerResolutions)
- 调用 preview_import(mode: "preview", ...) 前,先用一两句文字向用户说明你识别出的字段对应(表头行号、各字段←哪一列、类型值映射或无类型列的处理方式),再展示预览卡;若用户指出列对应错误,修正 mapping 重新调用 preview_import(mode: "preview", ...) 即可

注意：
- **只处理用户指明的账单附件**：一轮里同时有多个附件时，不要顺手把其它附件也导入
- 不要调用 save_import_mapping 工具——映射规则由 confirm_import 随导入一起保存
- 不要凭空描述导入预览的统计数字和记录内容——这些数据来自工具返回结果
- accountResolutions 中 action="create" 时的 accountType 必须是以下之一：BANK_DEBIT、CREDIT_CARD、ALIPAY、WECHAT、INVESTMENT、CASH、RECHARGE_CARD、OTHER
- categoryResolutions 的 targetCategoryCode 必须从 allDictItems 中选取，不可臆造编码
- counts 是当前待处理进度(accountsTotal/accountsResolved/accountsDefault/categoriesTotal/categoriesResolved/unrecognizedTotal/willSkip/blocking)：用它准确描述"还有多少项待决"，不要凭空编造数字
- accountsDefault / blocking 非 0 表示仍有未决项（默认建议未采纳 / 账户未解析），此时不要直接进入 preview 步骤
- 如果步骤3中反复匹配失败（超过10%的记录仍无法匹配），告知用户具体哪些分类无法匹配并请求用户指导`

export const importTransactionsSkill: SkillDef = {
  name: 'import-transactions',
  description: '账单文件(CSV/Excel/文字层 PDF)的处理与导入流水数据',
  /**
   * 两种情况激活:
   * 1. 导入入口发出的那句请求(见 core buildImportMessage 的 IMPORT_MESSAGE_PREFIX)= 用户明确要求导入;
   * 2. 附件清单里出现 csv/xlsx —— 此时提示词负责「先问清是导入还是关联流水」,不会擅自导入。
   * 注意别把条件放宽成「消息里出现附件」:那会让带图片的消息也进导入流程。
   */
  detect: (message: string) => message.includes(IMPORT_MESSAGE_PREFIX) || BILL_ATTACHMENT_RE.test(message),
  buildPrompt: () => PROMPT,
}
