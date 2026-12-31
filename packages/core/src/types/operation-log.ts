/** A6 回收站 / A7 操作日志 共享枚举与字段标签 */

export const OPERATION_SOURCES = ['WEB', 'APP', 'AI', 'IMPORT', 'AUTO', 'SMS'] as const;
export type OperationSource = typeof OPERATION_SOURCES[number];

export const OPERATION_SOURCE_LABELS: Record<OperationSource, string> = {
  WEB: 'Web',
  APP: 'App',
  AI: 'AI 助手',
  IMPORT: '导入',
  AUTO: '自动记账',
  SMS: '短信记账',
};

export const OPERATION_ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'RESTORE', 'PURGE'] as const;
export type OperationAction = typeof OPERATION_ACTIONS[number];

export const OPERATION_ACTION_LABELS: Record<OperationAction, string> = {
  CREATE: '新增',
  UPDATE: '修改',
  DELETE: '删除',
  RESTORE: '恢复',
  PURGE: '彻底删除',
};

export const OPERATION_ENTITY_TYPES = ['RECORD', 'ACCOUNT', 'BUDGET', 'RECURRING'] as const;
export type OperationEntityType = typeof OPERATION_ENTITY_TYPES[number];

export const OPERATION_ENTITY_LABELS: Record<OperationEntityType, string> = {
  RECORD: '流水',
  ACCOUNT: '账户',
  BUDGET: '预算',
  RECURRING: '固定收支',
};

/** 回收站对象类型与操作日志实体类型一致 */
export const TRASH_ENTITY_TYPES = OPERATION_ENTITY_TYPES;
export type TrashEntityType = OperationEntityType;

/** 各实体参与字段级 diff 的字段白名单（内部字段如 updatedAt/balance/nextGenerateAt 不记录） */
export const OPERATION_FIELD_WHITELIST: Record<OperationEntityType, string[]> = {
  RECORD: ['type', 'amount', 'date', 'remark', 'tags', 'accountId', 'fromAccountId', 'toAccountId', 'categoryCode', 'payer', 'ownerId', 'offsetAt', 'attachmentIds'],
  ACCOUNT: ['name', 'type', 'currency', 'initialBalance', 'accountNo', 'bankName', 'visibility', 'status'],
  BUDGET: ['name', 'type', 'year', 'month', 'amount', 'categoryCode', 'tags', 'ownerId', 'startDate', 'endDate', 'remark'],
  RECURRING: ['name', 'type', 'amount', 'remark', 'tags', 'accountId', 'toAccountId', 'categoryCode', 'payer', 'ownerId', 'cron', 'scheduleRule', 'holidayPolicy', 'active', 'recurringType', 'loanTotalAmount', 'loanRemainingAmount', 'loanInterestRate', 'loanInterestMethod', 'loanStartDate', 'loanTermMonths', 'loanMonthlyPayment'],
};

/** 字段中文名（操作日志详情展示用） */
export const OPERATION_FIELD_LABELS: Record<OperationEntityType, Record<string, string>> = {
  RECORD: {
    type: '类型', amount: '金额', date: '日期', remark: '备注', tags: '标签',
    accountId: '账户', fromAccountId: '转出账户', toAccountId: '转入账户',
    categoryCode: '分类', payer: '交易方', ownerId: '归属人', offsetAt: '平账状态', attachmentIds: '附件',
  },
  ACCOUNT: {
    name: '名称', type: '类型', currency: '币种', initialBalance: '初始余额',
    accountNo: '账号', bankName: '开户行', visibility: '可见性', status: '状态',
  },
  BUDGET: {
    name: '名称', type: '类型', year: '年份', month: '月份', amount: '金额',
    categoryCode: '分类', tags: '标签', ownerId: '归属人', startDate: '开始日期', endDate: '结束日期', remark: '备注',
  },
  RECURRING: {
    name: '名称', type: '类型', amount: '金额', remark: '备注', tags: '标签',
    accountId: '账户', toAccountId: '转入账户', categoryCode: '分类', payer: '交易方', ownerId: '归属人',
    cron: '周期', scheduleRule: '周期规则', holidayPolicy: '节假日策略', active: '启用状态', recurringType: '固定收支类型',
    loanTotalAmount: '贷款总额', loanRemainingAmount: '剩余本金', loanInterestRate: '年利率',
    loanInterestMethod: '还款方式', loanStartDate: '贷款开始日期', loanTermMonths: '总期数', loanMonthlyPayment: '月还款额',
  },
};

/** 字段值枚举的中文展示（其余值原样展示） */
export const OPERATION_VALUE_LABELS: Record<string, Record<string, string>> = {
  type: {
    INCOME: '收入', EXPENSE: '支出', TRANSFER: '转账',
    FIXED: '月度预算', FREE: '项目预算', PERIODIC: '周期', LOAN: '贷款',
    BANK_DEBIT: '借记卡', CREDIT_CARD: '信用卡', ALIPAY: '支付宝', WECHAT: '微信',
    CASH: '现金', RECHARGE_CARD: '充值卡', INVESTMENT: '投资账户', OTHER: '其他',
  },
  offsetAt: { __set__: '已平账', __unset__: '未平账' },
  active: { true: '启用', false: '停用' },
  holidayPolicy: { NONE: '不顺延', NEXT_WORKDAY: '节假日顺延', PREV_WORKDAY: '节假日前移' },
  loanInterestMethod: { EQUAL_INSTALLMENT: '等额本息', EQUAL_PRINCIPAL: '等额本金' },
  visibility: { PUBLIC: '公开', PRIVATE: '私密' },
  status: { ACTIVE: '正常', ARCHIVED: '已归档', FROZEN: '冻结' },
  currency: { CNY: '人民币', USD: '美元', EUR: '欧元', JPY: '日元', HKD: '港币', GBP: '英镑' },
};

export interface OperationLogChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface OperationLogItem {
  id: string;
  accountBookId: string;
  actorId: string;
  actorName: string | null;
  source: OperationSource | string;
  action: OperationAction | string;
  entityType: OperationEntityType | string;
  entityId: string;
  entityLabel: string | null;
  batchId: string | null;
  changes: OperationLogChange[];
  /** A8：所属批次是否已被撤销（撤销时间） */
  undoneAt: string | null;
  createdAt: string;
}

/** 操作日志列表项：单条日志或一个批次（同 batchId 的日志归组） */
export interface OperationLogGroup {
  batchId: string | null;
  items: OperationLogItem[];
  summary: string;
  createdAt: string;
  actorName: string | null;
  source: string;
  action: string;
  entityType: string;
  count: number;
  /** A8：该批次是否可撤销（仅 CREATE/UPDATE/DELETE 批次且未撤销） */
  undoable: boolean;
  /** A8：该批次是否已撤销 */
  undone: boolean;
}

/** A8 批量撤销冲突条目（当前状态已不允许还原） */
export interface OperationUndoConflict {
  entityType: string;
  entityId: string;
  entityLabel: string | null;
  field?: string;
  reason: string;
}

/** A8 批量撤销结果（restored/updated/deleted 为按撤销动作统计的实体数） */
export interface OperationUndoResult {
  success: true;
  batchId: string;
  undone: number;
  restored: number;
  updated: number;
  deleted: number;
}

export interface TrashItem {
  entityType: TrashEntityType;
  id: string;
  accountBookId: string;
  label: string;
  summary: string;
  deletedAt: string;
  deletedBy: string | null;
  deletedByName: string | null;
  expiresAt: string | null;
}

export interface TrashRestoreConflict {
  entityType: TrashEntityType;
  id: string;
  label: string;
  reason: string;
}

export interface TrashRef {
  entityType: TrashEntityType;
  id: string;
}

export interface TrashListResult {
  items: TrashItem[];
  retentionDays: number;
}

export interface TrashRestoreResult {
  restored: TrashRef[];
  restoredDependencies: TrashRef[];
}

export interface TrashPurgeResult {
  purged: TrashRef[];
  deletedAttachments: number;
}

export interface OperationLogListResult {
  groups: OperationLogGroup[];
  total: number;
  page: number;
  pageSize: number;
}
