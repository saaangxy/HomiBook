import { describe, expect, it } from 'vitest';
import iconv from 'iconv-lite';
import * as XLSX from 'xlsx';
import {
  detectEncoding,
  parseDateStr,
  parseAlipayCSV,
  resolveAlipayAccountName,
  parseWechatXlsx,
  resolveWechatAccountName,
  parseJdCSV,
  detectHeaderIndex,
  parseCsvWithMapping,
  detectBillSource,
  analyzeGenericTable,
  validateMappingParams,
  parseGenericTable,
  isPdfFile,
} from '../src/services/import/parsers.js';

// ============ 通用工具 ============

describe('detectEncoding', () => {
  it('UTF-8 BOM 识别为 utf8', () => {
    const buf = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('任意内容', 'utf8')]);
    expect(detectEncoding(buf)).toBe('utf8');
  });

  it('UTF-8 无 BOM 中文内容 → utf8(严格解码,含通用 CSV)', () => {
    const buf = Buffer.from('日期,金额,类型\n2024-01-15,25,支出', 'utf8');
    expect(detectEncoding(buf)).toBe('utf8');
  });

  it('UTF-8 无 BOM 且含支付宝表头关键词 → utf8', () => {
    const buf = Buffer.from('交易时间,收/支\n', 'utf8');
    expect(detectEncoding(buf)).toBe('utf8');
  });

  it('GBK 编码内容回退 gbk', () => {
    const buf = iconv.encode('交易时间,金额\n', 'gbk');
    expect(detectEncoding(buf)).toBe('gbk');
  });

  it('空 buffer 按合法 UTF-8 处理;截断序列回退 gbk', () => {
    expect(detectEncoding(Buffer.alloc(0))).toBe('utf8');
    // 单 0xEF 是不完整的三字节序列,严格解码失败 → gbk
    expect(detectEncoding(Buffer.from([0xEF]))).toBe('gbk');
  });
});

describe('parseDateStr', () => {
  it('标准日期时间 → 本地日期时间(时刻等价 +08:00 解析)', () => {
    expect(new Date(parseDateStr('2024-01-15 10:30:00')!).toISOString()).toBe('2024-01-15T02:30:00.000Z');
  });

  it('斜杠与单位数月日', () => {
    expect(new Date(parseDateStr('2024/1/5')!).toISOString()).toBe('2024-01-04T16:00:00.000Z');
  });

  it('中文日期格式', () => {
    expect(new Date(parseDateStr('2024年1月15日 10时30分')!).toISOString()).toBe('2024-01-15T02:30:00.000Z');
  });

  it('空串返回 null', () => {
    expect(parseDateStr('')).toBeNull();
  });

  it('数字不足 3 段返回 null', () => {
    expect(parseDateStr('2024-01')).toBeNull();
    expect(parseDateStr('abc')).toBeNull();
  });

  it('非法日期(13月/2月30日)返回 null', () => {
    expect(parseDateStr('2024-13-01')).toBeNull();
    expect(parseDateStr('2024-02-30')).toBeNull();
  });

  it('紧凑日期 YYYYMMDD / YYYYMMDDHHmmss(PDF/银行流水)', () => {
    expect(parseDateStr('20260101')).toBe('2026-01-01T00:00:00');
    expect(parseDateStr('20260101 10:30:00')).toBe('2026-01-01T10:30:00');
    expect(parseDateStr('20260101103000')).toBe('2026-01-01T10:30:00');
    expect(parseDateStr('20260101 1030')).toBe('2026-01-01T10:30:00');
  });

  it('点分隔日期与 Excel 日期序列号', () => {
    expect(parseDateStr('2024.01.05')).toBe('2024-01-05T00:00:00');
    // 46023 = 2026-01-01(1900 日期系统)
    expect(parseDateStr('46023')).toBe('2026-01-01T00:00:00');
  });
});

// ============ 支付宝 ============

describe('resolveAlipayAccountName', () => {
  it('空名回退 支付宝', () => {
    expect(resolveAlipayAccountName('')).toBe('支付宝');
  });

  it('子账户拆分:花呗/余额宝/余利宝/蚂蚁财富 保留为独立账户名', () => {
    for (const n of ['花呗', '余额宝', '余利宝', '蚂蚁财富']) {
      expect(resolveAlipayAccountName(n)).toBe(n);
    }
  });

  it('钱包余额相关的内部名归一为 支付宝', () => {
    for (const n of ['支付宝', '账户余额', '集分宝', '红包', '淘金币', '他人代付']) {
      expect(resolveAlipayAccountName(n)).toBe('支付宝');
    }
  });

  it('外部账户名保持原样', () => {
    expect(resolveAlipayAccountName('招商银行(1234)')).toBe('招商银行(1234)');
  });
});

/** 构造支付宝 CSV 文本 */
function alipayCsv(rows: string[][], opts: { header?: string[]; preamble?: string[] } = {}): string {
  const header = opts.header ?? [
    '交易时间', '交易分类', '交易对方', '对方账号', '商品说明', '收/支', '金额', '收/付款方式', '交易状态', '交易订单号', '商家订单号', '备注',
  ];
  const lines = [...(opts.preamble ?? []), header.join(','), ...rows.map((r) => r.join(','))];
  return lines.join('\n');
}

/** 标准支出行字段(按 alipayCsv 表头顺序) */
const ALI_ROW = {
  date: '2024-01-15 10:30:00',
  category: '餐饮美食',
  counterparty: '肯德基',
  counterpartyAccount: '',
  description: '午餐',
  direction: '支出',
  amount: '35.50',
  paymentMethod: '招商银行(1111)',
  status: '交易成功',
  orderNo: '',
  merchantNo: '',
  remark: '',
};
const aliRow = (over: Partial<typeof ALI_ROW> = {}): string[] => Object.values({ ...ALI_ROW, ...over });

describe('parseAlipayCSV', () => {
  it('找不到表头行 → 报错', () => {
    const r = parseAlipayCSV(Buffer.from('不是支付宝文件\n没有表头\n', 'utf8'));
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0]).toContain('无法找到CSV表头行');
  });

  it('基本支出行', () => {
    const r = parseAlipayCSV(Buffer.from(alipayCsv([aliRow()]), 'utf8'));
    expect(r.errors).toHaveLength(0);
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0];
    expect(row.type).toBe('EXPENSE');
    expect(row.amount).toBe(35.5);
    expect(row.accountName).toBe('招商银行(1111)');
    expect(row.toAccountName).toBeNull();
    expect(row.payer).toBe('肯德基');
    expect(row.categoryCode).toBe('餐饮美食');
    expect(row.remark).toBe('午餐');
    expect(row.tags).toEqual(['导入', '支付宝']);
    expect(row.rowIndex).toBe(2);
  });

  it('收入方向 → INCOME', () => {
    const r = parseAlipayCSV(Buffer.from(alipayCsv([aliRow({ direction: '收入', amount: '100.00' })]), 'utf8'));
    expect(r.rows[0].type).toBe('INCOME');
  });

  it('交易关闭/已关闭行被跳过', () => {
    const r = parseAlipayCSV(
      Buffer.from(alipayCsv([aliRow({ status: '交易关闭' }), aliRow({ status: '已关闭' })]), 'utf8'),
    );
    expect(r.rows).toHaveLength(0);
  });

  it('金额为 0 或非数字被跳过', () => {
    const r = parseAlipayCSV(Buffer.from(alipayCsv([aliRow({ amount: '0' }), aliRow({ amount: 'abc' })]), 'utf8'));
    expect(r.rows).toHaveLength(0);
    expect(r.errors).toHaveLength(0);
  });

  it('日期无法解析 → 记入 errors 且跳过该行', () => {
    const r = parseAlipayCSV(Buffer.from(alipayCsv([aliRow({ date: 'bad-date' })]), 'utf8'));
    expect(r.rows).toHaveLength(0);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain('日期格式无法解析');
  });

  it('有前导说明行时错误行号与数据行号按原文件偏移', () => {
    // 前导 2 行 + 表头 1 行 → 首条数据在第 4 行
    const r = parseAlipayCSV(
      Buffer.from(alipayCsv([aliRow(), aliRow({ date: 'bad-date' })], { preamble: ['支付宝交易明细查询', '起始时间:2024-01-01'] }), 'utf8'),
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].rowIndex).toBe(4);
    expect(r.errors[0]).toContain('第5行');
  });

  it('GBK 编码文件正常解析', () => {
    const r = parseAlipayCSV(iconv.encode(alipayCsv([aliRow()]), 'gbk'));
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].payer).toBe('肯德基');
  });

  it('收/支方式 列名兼容(旧版导出)', () => {
    const header = [
      '交易时间', '交易分类', '交易对方', '对方账号', '商品说明', '收/支', '金额', '收/支方式', '交易状态', '交易订单号', '商家订单号', '备注',
    ];
    const r = parseAlipayCSV(Buffer.from(alipayCsv([aliRow()], { header }), 'utf8'));
    expect(r.rows[0].accountName).toBe('招商银行(1111)');
  });

  describe('不计收支分支推断', () => {
    const neutral = { direction: '不计收支', status: '交易成功' };

    it('花呗还款(信用借还) → TRANSFER 到 花呗(子账户已拆分)', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '信用借还', counterparty: '花呗', description: '花呗还款' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('花呗');
    });

    it('描述含收益 → INCOME', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '投资理财', description: '余额宝-收益发放' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('INCOME');
    });

    it('提现到银行卡 → TRANSFER 到对方账户', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, description: '提现-到银行卡', counterparty: '招商银行(2222)' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('招商银行(2222)');
    });

    it('充值 → TRANSFER 到 支付宝', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, description: '充值-话费充值' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('支付宝');
    });

    it('余额宝-转出到银行卡 → 余额宝 → 银行卡(子账户已拆分,2026-09 真实账单回归)', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({
          ...neutral,
          category: '投资理财',
          counterparty: '中国农业银行',
          counterpartyAccount: 'myt***@igwfmc.com',
          description: '余额宝-转出到银行卡',
          paymentMethod: '中国农业银行储蓄卡(5172)',
        })]), 'utf8'),
      );
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].accountName).toBe('余额宝');
      expect(r.rows[0].toAccountName).toBe('中国农业银行储蓄卡(5172)');
    });
    it('余额宝转入 → TRANSFER 到 余额宝', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '投资理财', counterparty: '余额宝', description: '转入' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('余额宝');
    });

    it('支付宝转入到余利宝(网商银行) → 余利宝已是独立账户,不再内部跳过(2026-09 真实账单回归)', () => {
      // 子账户拆分后「余利宝」与「支付宝」是两个账户:这是一笔真实的账户间转账,不能再丢弃
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '投资理财', counterparty: '网商银行', description: '支付宝转入到余利宝', paymentMethod: '账户余额' })]), 'utf8'),
      );
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('余利宝');
    });

    it('银行卡转入余利宝 → TRANSFER 到 余利宝', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '投资理财', counterparty: '网商银行', description: '支付宝转入到余利宝', paymentMethod: '农业银行储蓄卡(5172)' })]), 'utf8'),
      );
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('余利宝');
    });

    it('蚂蚁财富 → TRANSFER 到 蚂蚁财富', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '投资理财', counterparty: '蚂蚁财富', description: '买入' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('蚂蚁财富');
    });

    it('蚂蚁智还转出到银行卡 → TRANSFER 到银行卡', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '投资理财', counterparty: '招商银行(3333)', description: '蚂蚁智还-转出到银行卡' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('TRANSFER');
      expect(r.rows[0].toAccountName).toBe('招商银行(3333)');
    });

    it('退款成功状态 → INCOME', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, status: '退款成功' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('INCOME');
    });

    it('无法识别的不计收支 → UNKNOWN', () => {
      const r = parseAlipayCSV(
        Buffer.from(alipayCsv([aliRow({ ...neutral, category: '其他', description: '某操作' })]), 'utf8'),
      );
      expect(r.rows[0].type).toBe('UNKNOWN');
    });
  });

  it('账户与目标账户均为 支付宝 的内部转账被跳过', () => {
    // 花呗还款但付款方式也是内部账户(花呗) → 支付宝→支付宝
    const r = parseAlipayCSV(
      Buffer.from(alipayCsv([aliRow({ direction: '不计收支', category: '信用借还', counterparty: '花呗', description: '花呗还款', paymentMethod: '花呗' })]), 'utf8'),
    );
    expect(r.rows).toHaveLength(0);
  });

  it('备注拼接:说明|对方|状态(非交易成功)|订单|商户单|备注', () => {
    const r = parseAlipayCSV(
      Buffer.from(alipayCsv([aliRow({
        counterpartyAccount: '2088@qq.com',
        status: '退款成功',
        orderNo: '202401150001',
        merchantNo: 'M001',
        remark: '自定义备注',
      })]), 'utf8'),
    );
    expect(r.rows[0].remark).toBe('午餐 | 对方:2088@qq.com | 状态:退款成功 | 订单:202401150001 | 商户单:M001 | 自定义备注');
  });

  it('状态为交易成功时备注不含状态段', () => {
    const r = parseAlipayCSV(Buffer.from(alipayCsv([aliRow()]), 'utf8'));
    expect(r.rows[0].remark).toBe('午餐');
  });

  it('前导说明行不影响表头定位', () => {
    const r = parseAlipayCSV(
      Buffer.from(alipayCsv([aliRow()], { preamble: ['支付宝交易明细查询', '起始时间:2024-01-01'] }), 'utf8'),
    );
    expect(r.rows).toHaveLength(1);
  });
});

// ============ 微信 ============

describe('resolveWechatAccountName', () => {
  it('空名与占位符 / 与 \\ 回退 微信', () => {
    expect(resolveWechatAccountName('')).toBe('微信');
    expect(resolveWechatAccountName('/')).toBe('微信');
    expect(resolveWechatAccountName('\\')).toBe('微信');
  });

  it('零钱/零钱通归一为 微信', () => {
    expect(resolveWechatAccountName('零钱')).toBe('微信');
    expect(resolveWechatAccountName('零钱通')).toBe('微信');
  });

  it('外部账户名保持原样', () => {
    expect(resolveWechatAccountName('招商银行')).toBe('招商银行');
  });
});

/** 构造微信 XLSX buffer(aoa: 二维数组,首行为表头前可插入 preamble) */
function wechatXlsx(rows: unknown[][]): Buffer {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

const WX_HEADER = ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'];
const wxRow = (over: Record<string, unknown> = {}): unknown[] => {
  const r = {
    time: '2024-01-15 10:30:00',
    tradeType: '商户消费',
    counterparty: '美团',
    product: '外卖订单',
    direction: '支出',
    amount: '25.00',
    paymentMethod: '零钱',
    status: '支付成功',
    orderNo: '10001',
    merchantNo: 'M01',
    remark: '/',
    ...over,
  };
  return [r.time, r.tradeType, r.counterparty, r.product, r.direction, r.amount, r.paymentMethod, r.status, r.orderNo, r.merchantNo, r.remark];
};

describe('parseWechatXlsx', () => {
  it('找不到表头 → 报错', () => {
    const r = parseWechatXlsx(wechatXlsx([['微信支付账单明细'], ['没有表头列']]));
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0]).toContain('无法找到表头行');
  });

  it('基本支出行(字符串日期)', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ paymentMethod: '招商银行' })]));
    expect(r.errors).toHaveLength(0);
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0];
    expect(row.type).toBe('EXPENSE');
    expect(new Date(row.date).toISOString()).toBe('2024-01-15T02:30:00.000Z');
    expect(row.amount).toBe(25);
    expect(row.accountName).toBe('招商银行');
    expect(row.payer).toBe('美团');
    expect(row.categoryCode).toBe('商户消费');
    expect(row.tags).toEqual(['导入', '微信']);
  });

  it('Excel 序列号日期(北京墙上时间语义) → 本地日期时间(时刻等价)', () => {
    // serial 45306 = 2024-01-15 00:00 北京时间 → UTC 前一日 16:00
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ time: 45306, paymentMethod: '招商银行' })]));
    expect(new Date(r.rows[0].date).toISOString()).toBe('2024-01-14T16:00:00.000Z');
  });

  it('含时间成分的 Excel 序列号与字符串路径一致(无 8 小时偏移)', () => {
    // serial 45306.4375 = 2024-01-15 10:30 北京时间 = 02:30 UTC
    const serial = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ time: 45306.4375, paymentMethod: '招商银行' })]));
    const str = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ time: '2024-01-15 10:30:00', paymentMethod: '招商银行' })]));
    expect(new Date(serial.rows[0].date).toISOString()).toBe('2024-01-15T02:30:00.000Z');
    expect(serial.rows[0].date).toBe(str.rows[0].date);
  });

  it('收入方向 → INCOME', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ direction: '收入' })]));
    expect(r.rows[0].type).toBe('INCOME');
  });

  it('方向只由「收/支」决定：退款状态不参与翻转', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ status: '已退款', direction: '支出' })]));
    expect(r.rows[0].type).toBe('EXPENSE');
  });

  it('已退款(¥X) 部分退款标注 + 支出 → EXPENSE', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ status: '已退款(¥5.40)', direction: '支出', tradeType: '商户消费' })]));
    expect(r.rows[0].type).toBe('EXPENSE');
    expect(r.rows[0].amount).toBe(25);
  });

  it('已退款¥X 退款入账行 + 收入 → INCOME', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ status: '已退款¥5.40', direction: '收入', tradeType: '快团团-退款' })]));
    expect(r.rows[0].type).toBe('INCOME');
  });

  it('已全额退款：支出行保持 EXPENSE，退款行（+收入）为 INCOME', () => {
    // 微信的全额退款会成对出现两条：原消费(支出) + 退款(收入)。
    // 若把支出行也翻成收入，同一笔钱会被记两次收入
    const spend = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ status: '已全额退款', direction: '支出', tradeType: '商户消费' })]));
    expect(spend.rows[0].type).toBe('EXPENSE');
    const refund = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ status: '已全额退款', direction: '收入', tradeType: '京东商城平台商户-退款' })]));
    expect(refund.rows[0].type).toBe('INCOME');
  });

  it('零钱充值 → TRANSFER 到 微信', () => {
    // 支付方式为银行卡才不会被内部跳过
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ tradeType: '零钱充值', paymentMethod: '招商银行' })]));
    expect(r.rows[0].type).toBe('TRANSFER');
    expect(r.rows[0].toAccountName).toBe('微信');
  });

  it('零钱提现 → TRANSFER 到支付方式账户', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ tradeType: '零钱提现', paymentMethod: '招商银行' })]));
    expect(r.rows[0].type).toBe('TRANSFER');
    expect(r.rows[0].toAccountName).toBe('招商银行');
  });

  it('零钱→零钱(微信内部)转账被跳过', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ tradeType: '零钱充值', paymentMethod: '零钱' })]));
    expect(r.rows).toHaveLength(0);
  });

  it('空首单元格与 --- 分隔行被跳过', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, [''], wxRow({ paymentMethod: '招商银行' }), ['---分隔---'], ['', 'x']]));
    expect(r.rows).toHaveLength(1);
  });

  it('金额为 0 被跳过', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ amount: '0' })]));
    expect(r.rows).toHaveLength(0);
  });

  it('备注: 占位 / 字段不进备注,退款状态进备注', () => {
    const r = parseWechatXlsx(wechatXlsx([WX_HEADER, wxRow({ product: '/', status: '已全额退款', merchantNo: '/', remark: '/' })]));
    expect(r.rows[0].remark).toBe('状态:已全额退款 | 订单:10001');
  });
});

// ============ 京东 ============

/** 构造京东 CSV 文本 */
function jdCsv(rows: string[][], opts: { header?: string[]; preamble?: string[] } = {}): string {
  const header = opts.header ?? [
    '交易时间', '商户名称', '交易说明', '收/支', '金额', '收/付款方式', '交易状态', '交易分类', '交易订单号', '商家订单号', '备注',
  ];
  const lines = [...(opts.preamble ?? []), header.join(','), ...rows.map((r) => r.join(','))];
  return lines.join('\n');
}

const JD_ROW = {
  date: '2024-01-15 10:30:00',
  merchantName: '京东超市',
  description: '购买商品',
  direction: '支出',
  amount: '88.80',
  paymentMethod: '京东白条',
  status: '交易成功',
  category: '日用百货',
  orderNo: 'JD001',
  merchantOrderNo: 'JM001',
  remark: '',
};
const jdRow = (over: Partial<typeof JD_ROW> = {}): string[] => Object.values({ ...JD_ROW, ...over });

describe('parseJdCSV', () => {
  it('找不到表头行 → 报错', () => {
    const r = parseJdCSV(Buffer.from('京东交易流水\n无表头\n', 'utf8'));
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0]).toContain('无法找到CSV表头行');
  });

  it('基本支出行(白条归一为 京东)', () => {
    const r = parseJdCSV(Buffer.from(jdCsv([jdRow()]), 'utf8'));
    expect(r.errors).toHaveLength(0);
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0];
    expect(row.type).toBe('EXPENSE');
    expect(row.accountName).toBe('京东');
    expect(row.payer).toBe('京东超市');
    expect(row.categoryCode).toBe('日用百货');
    expect(row.tags).toEqual(['导入', '京东']);
  });

  it('GBK 编码正常解析', () => {
    const r = parseJdCSV(iconv.encode(jdCsv([jdRow({ paymentMethod: '招商银行' })]), 'gbk'));
    expect(r.rows[0].accountName).toBe('招商银行');
  });

  it('收入方向 → INCOME', () => {
    const r = parseJdCSV(Buffer.from(jdCsv([jdRow({ direction: '收入' })]), 'utf8'));
    expect(r.rows[0].type).toBe('INCOME');
  });

  it('不计收支 + 白条还款 → TRANSFER 到 京东', () => {
    const r = parseJdCSV(
      Buffer.from(jdCsv([jdRow({ direction: '不计收支', description: '白条主动还款', paymentMethod: '招商银行' })]), 'utf8'),
    );
    expect(r.rows[0].type).toBe('TRANSFER');
    expect(r.rows[0].toAccountName).toBe('京东');
  });

  it('不计收支 + 退款(状态或描述) → INCOME', () => {
    const a = parseJdCSV(Buffer.from(jdCsv([jdRow({ direction: '不计收支', status: '退款成功' })]), 'utf8'));
    expect(a.rows[0].type).toBe('INCOME');
    const b = parseJdCSV(Buffer.from(jdCsv([jdRow({ direction: '不计收支', description: '退款入账' })]), 'utf8'));
    expect(b.rows[0].type).toBe('INCOME');
  });

  it('不计收支 其余情况 → UNKNOWN', () => {
    const r = parseJdCSV(Buffer.from(jdCsv([jdRow({ direction: '不计收支' })]), 'utf8'));
    expect(r.rows[0].type).toBe('UNKNOWN');
  });

  it('白条→京东(内部)转账被跳过', () => {
    const r = parseJdCSV(
      Buffer.from(jdCsv([jdRow({ direction: '不计收支', description: '白条主动还款', paymentMethod: '京东白条' })]), 'utf8'),
    );
    expect(r.rows).toHaveLength(0);
  });

  it('备注拼接:说明|商户|状态|订单|商户单|备注', () => {
    const r = parseJdCSV(Buffer.from(jdCsv([jdRow({ status: '退款成功', remark: '备注内容' })]), 'utf8'));
    expect(r.rows[0].remark).toBe('购买商品 | 商户:京东超市 | 状态:退款成功 | 订单:JD001 | 商户单:JM001 | 备注内容');
  });
});

// ============ 通用 CSV ============

describe('detectHeaderIndex', () => {
  it('表头在首行', () => {
    const lines = ['日期,金额,类型,账户,备注', '2024-01-15,25.00,支出,现金,午餐'];
    expect(detectHeaderIndex(lines)).toBe(0);
  });

  it('跳过前置标题行定位表头', () => {
    const lines = ['某记账App导出', '导出时间:2024-01-16', '日期,金额,类型,账户', '2024-01-15,25,支出,现金'];
    expect(detectHeaderIndex(lines)).toBe(2);
  });

  it('无有效表头返回 0', () => {
    const lines = ['一行普通文本', '另一行文本'];
    expect(detectHeaderIndex(lines)).toBe(0);
  });
});

describe('parseCsvWithMapping', () => {
  const mapping = {
    date: '日期', amount: '金额', type: '类型', account: '账户', toAccount: '目标账户', payer: '交易对方', category: '分类', remark: '备注',
  };

  const CSV_HEADER = '日期,金额,类型,账户,目标账户,交易对方,分类,备注';
  const csv = (dataLines: string[], opts: { preamble?: string[]; header?: string } = {}) =>
    [...(opts.preamble ?? []), opts.header ?? CSV_HEADER, ...dataLines].join('\n');

  it('按列名自动定位表头并解析', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15 10:30:00,25.50,支出,现金,,美团,餐饮,午餐'])),
      mapping,
      {},
    );
    expect(r.errors).toHaveLength(0);
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0];
    expect(row.type).toBe('EXPENSE');
    expect(row.amount).toBe(25.5);
    expect(row.accountName).toBe('现金');
    expect(row.payer).toBe('美团');
    expect(row.categoryCode).toBe('餐饮');
    expect(row.remark).toBe('午餐');
    expect(row.tags).toEqual(['导入', 'CSV']);
  });

  it('支持归属人列(columnMapping.owner → ownerName)', () => {
    const header = `${CSV_HEADER},归属人`;
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15 10:30:00,25.50,支出,现金,,美团,餐饮,午餐,张三'], { header })),
      { ...mapping, owner: '归属人' },
      {},
    );
    expect(r.errors).toHaveLength(0);
    expect(r.rows[0].ownerName).toBe('张三');
    // 未映射归属人列时为空
    const r2 = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15 10:30:00,25.50,支出,现金,,美团,餐饮,午餐'])),
      mapping,
      {},
    );
    expect(r2.rows[0].ownerName).toBeNull();
  });

  it('找不到表头 → 报错', () => {
    const r = parseCsvWithMapping(Buffer.from('no,header,here'), mapping, {});
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0]).toContain('无法定位CSV表头行');
  });

  it('手动指定表头行号', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15 10:30:00,25,支出,现金'], { preamble: ['导出说明', '第二行说明'] })),
      mapping,
      {},
      3,
    );
    expect(r.rows).toHaveLength(1);
  });

  it('表头行号超界 → 报错', () => {
    const r = parseCsvWithMapping(Buffer.from(csv([])), mapping, {}, 99);
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0]).toContain('超出文件总行数');
  });

  it('金额带货币符号与千分位被清洗(CSV 规范:含逗号字段加引号)', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15,"\u00a51,234.50",支出,现金'])),
      mapping,
      {},
    );
    expect(r.rows[0].amount).toBe(1234.5);
  });

  it('金额带全角货币符号与中文单位被清洗', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15,\uffe5 99.00元,支出,现金'])),
      mapping,
      {},
    );
    expect(r.rows[0].amount).toBe(99);
  });

  it('typeMapping 显式映射优先', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15,25,买,现金'])),
      mapping,
      { 买: 'EXPENSE' },
    );
    expect(r.rows[0].type).toBe('EXPENSE');
  });

  it('类型自动推断:收入/不计收支/未知值', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv([
        '2024-01-15,25,收入,现金',
        '2024-01-15,25,不计收支,现金',
        '2024-01-15,25,退款,现金',
      ])),
      mapping,
      {},
    );
    expect(r.rows.map((x) => x.type)).toEqual(['INCOME', 'TRANSFER', 'UNKNOWN']);
  });

  it('无类型列 → 按金额正负推断(正数收入/负数支出),账户缺省为 导入账户', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15,25', '2024-01-16,-30'], { header: '日期,金额' })),
      mapping,
      {},
    );
    expect(r.rows.map(x => x.type)).toEqual(['INCOME', 'EXPENSE']);
    expect(r.rows[1].amount).toBe(30);
    expect(r.rows[0].accountName).toBe('导入账户');
  });

  it('转账带目标账户', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15,100,转账,现金,招商银行'])),
      mapping,
      {},
    );
    expect(r.rows[0].type).toBe('TRANSFER');
    expect(r.rows[0].toAccountName).toBe('招商银行');
  });

  it('日期无法解析 → 记入 errors', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['bad-date,25,支出,现金'])),
      mapping,
      {},
    );
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0]).toContain('日期格式无法解析');
  });

  it('金额为 0 的行被跳过', () => {
    const r = parseCsvWithMapping(
      Buffer.from(csv(['2024-01-15,0,支出,现金'])),
      mapping,
      {},
    );
    expect(r.rows).toHaveLength(0);
    expect(r.errors).toHaveLength(0);
  });
});

describe('parseCsvWithMapping (Excel)', () => {
  const mapping = {
    date: '日期', amount: '金额', type: '类型', account: '账户', toAccount: '目标账户', payer: '交易对方', category: '分类', remark: '备注',
  };
  const toXlsx = (rows: unknown[][]): Buffer => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  };
  const HEADER = ['日期', '金额', '类型', '账户', '目标账户', '交易对方', '分类', '备注'];

  it('按列名自动定位表头并解析 xlsx', () => {
    const r = parseCsvWithMapping(
      toXlsx([['导出说明'], HEADER, ['2024-01-15 10:30:00', 25.5, '支出', '现金', '', '美团', '餐饮', '午餐']]),
      mapping,
      {},
    );
    expect(r.errors).toHaveLength(0);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].amount).toBe(25.5);
    expect(r.rows[0].type).toBe('EXPENSE');
    expect(r.rows[0].accountName).toBe('现金');
    expect(r.rows[0].tags).toEqual(['导入', 'Excel']);
  });

  it('手动指定表头行号 / 超界报错', () => {
    const buf = toXlsx([['说明一'], ['说明二'], HEADER, ['2024-01-15', 10, '收入', '现金']]);
    const ok = parseCsvWithMapping(buf, mapping, {}, 3);
    expect(ok.rows).toHaveLength(1);
    const bad = parseCsvWithMapping(buf, mapping, {}, 99);
    expect(bad.rows).toHaveLength(0);
    expect(bad.errors[0]).toContain('超出文件总行数');
  });

  it('找不到表头 → 报错', () => {
    const r = parseCsvWithMapping(toXlsx([['a', 'b', 'c']]), mapping, {});
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0]).toContain('无法定位CSV表头行');
  });
});

// ============ 账单来源识别(聊天窗口拖文件时用) ============

describe('detectBillSource', () => {
  /** 造一个 xlsx buffer */
  const xlsx = (rows: unknown[][]): Buffer => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  };

  it('支付宝 CSV:表头含「交易对方 / 商品说明」', () => {
    const text = '标题,支付宝交易记录明细查询\n交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注\n';
    expect(detectBillSource(Buffer.from(text, 'utf8'), 'alipay.csv')).toBe('alipay');
  });

  it('京东 CSV:与支付宝同样是「交易时间,」开头,靠「商户名称 / 交易说明」区分', () => {
    const text = '交易时间,商户名称,交易说明,收/支,金额,收/付款方式,交易状态,交易分类,交易订单号,商家订单号,备注\n';
    expect(detectBillSource(Buffer.from(text, 'utf8'), 'jd.csv')).toBe('jd');
  });

  it('微信 xlsx:表头含「当前状态 / 交易单号」', () => {
    const buf = xlsx([
      ['微信支付账单明细'],
      ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'],
    ]);
    expect(detectBillSource(buf, 'wechat.xlsx')).toBe('wechat');
  });

  it('GBK 编码的支付宝 CSV 也能识别', () => {
    const text = '交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式\n';
    expect(detectBillSource(iconv.encode(text, 'gbk'), 'alipay.csv')).toBe('alipay');
  });

  it('没有扩展名时按文件头判断(看 zip 头)', () => {
    expect(detectBillSource(xlsx([['交易时间', '当前状态', '交易单号']]), 'noext')).toBe('wechat');
  });

  it('普通 CSV / 普通 Excel / 空 / 二进制 → null(按普通附件处理)', () => {
    expect(detectBillSource(Buffer.from('日期,金额,类型\n2024-01-15,25,支出', 'utf8'), 'x.csv')).toBeNull();
    expect(detectBillSource(xlsx([['姓名', '金额'], ['张三', 10]]), 'x.xlsx')).toBeNull();
    expect(detectBillSource(Buffer.alloc(0), 'empty.csv')).toBeNull();
    expect(detectBillSource(Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff]), 'bin.dat')).toBeNull();
  });

  it('有「交易时间」表头但列都不认识 → null', () => {
    expect(detectBillSource(Buffer.from('交易时间,自定义列A,自定义列B\n', 'utf8'), 'other.csv')).toBeNull();
    expect(detectBillSource(xlsx([['交易时间', '自定义列A']]), 'other.xlsx')).toBeNull();
  });
});

// ============ 通用表格(其他 CSV/Excel):表结构分析 + 助手字段映射 ============

describe('analyzeGenericTable', () => {
  it('CSV:定位表头行并返回列头/样本行/各列去重取值/自动建议映射', async () => {
    const csv = [
      '某银行交易明细',
      '交易日期,交易金额,收支,对方户名,摘要',
      '2024-01-05,¥99.00,支出,美团,午饭',
      '2024-01-06,12.50,支出,地铁,通勤',
      '2024-01-07,100,收入,工资,发薪',
      '2024-01-08,8,支出,便利店,零食',
      '2024-01-09,6,支出,便利店,饮料',
      '2024-01-10,5,支出,便利店,水',
    ].join('\n');
    const a = await analyzeGenericTable(Buffer.from(csv, 'utf8'), 'bank.csv');
    expect(a.headerRow).toBe(2);
    expect(a.headers).toEqual(['交易日期', '交易金额', '收支', '对方户名', '摘要']);
    expect(a.totalRows).toBe(6);
    expect(a.sampleRows).toHaveLength(5);
    expect(a.sampleRows[0]).toMatchObject({ 交易日期: '2024-01-05', 交易金额: '¥99.00', 收支: '支出' });
    // 每列去重取值:类型列只出现 支出/收入 两个值
    expect(a.columns.find(c => c.header === '收支')).toMatchObject({ distinctCount: 2, truncated: false });
    expect(a.autoSuggestedMapping.columnMapping).toMatchObject({ date: '交易日期', amount: '交易金额', type: '收支' });
    expect(a.autoSuggestedMapping.typeMapping).toMatchObject({ 支出: 'EXPENSE', 收入: 'INCOME' });
    // firstRows 用于表头识别不准时改 headerRow
    expect(a.firstRows[0]).toEqual(['某银行交易明细']);
  });

  it('Excel(仅第一个工作表):同样识别表头并支持 xls/xlsx', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['日期', '金额', '类型', '账户'],
      ['2024-02-01', 20, '支出', '微信'],
      ['2024-02-02', 30, '收入', '微信'],
    ]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const a = await analyzeGenericTable(buf, 'bill.xlsx');
    expect(a.headerRow).toBe(1);
    expect(a.headers).toEqual(['日期', '金额', '类型', '账户']);
    expect(a.totalRows).toBe(2);
  });

  it('去重值超过 10 个时截断并标记 truncated', async () => {
    const rows = ['日期,金额,类型,备注'];
    for (let i = 1; i <= 12; i++) rows.push(`2024-03-${String(i).padStart(2, '0')},${i},支出,备注${i}`);
    const a = await analyzeGenericTable(Buffer.from(rows.join('\n'), 'utf8'), 'x.csv');
    const remarkCol = a.columns.find(c => c.header === '备注')!;
    expect(remarkCol.distinctCount).toBe(12);
    expect(remarkCol.samples).toHaveLength(10);
    expect(remarkCol.truncated).toBe(true);
  });

  it('空文件或无数据行抛出可读错误', async () => {
    await expect(analyzeGenericTable(Buffer.alloc(0), 'empty.csv')).rejects.toThrow('文件无数据');
    await expect(analyzeGenericTable(Buffer.from('日期,金额,类型\n', 'utf8'), 'header-only.csv')).rejects.toThrow('文件无数据');
  });
});

describe('validateMappingParams', () => {
  const ok = { columnMapping: { date: '日期', amount: '金额', type: '类型' }, typeMapping: { 支出: 'EXPENSE' } };

  it('合法参数通过并清理列名首尾空白', () => {
    const r = validateMappingParams({ ...ok, headerRow: 2 });
    expect(r).toEqual({ ok: true, mapping: { columnMapping: ok.columnMapping, typeMapping: ok.typeMapping, headerRow: 2 } });
  });

  it('缺必填字段(date/amount)报错;type 列可选', () => {
    const missingAmount = validateMappingParams({ columnMapping: { date: '日期' }, typeMapping: {} });
    expect(missingAmount.ok).toBe(false);
    if (!missingAmount.ok) expect(missingAmount.error).toContain('amount');
    const noType = validateMappingParams({ columnMapping: { date: '日期', amount: '金额' } });
    expect(noType.ok).toBe(true);
    if (noType.ok) expect(noType.mapping.typeMapping).toEqual({});
  });

  it('fixedType 支持固定整表类型;非法值报错', () => {
    const ok = validateMappingParams({ columnMapping: { date: '日期', amount: '金额' }, fixedType: 'EXPENSE' });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.mapping.fixedType).toBe('EXPENSE');
    expect(validateMappingParams({ columnMapping: { date: '日期', amount: '金额' }, fixedType: 'OUT' }).ok).toBe(false);
  });

  it('未知字段名报错并列出可用字段', () => {
    const r = validateMappingParams({ columnMapping: { ...ok.columnMapping, foo: 'x' }, typeMapping: {} });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('foo');
  });

  it('typeMapping 值非法报错', () => {
    const r = validateMappingParams({ columnMapping: ok.columnMapping, typeMapping: { 支出: 'OUT' } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('OUT');
  });

  it('headerRow 非正整数报错', () => {
    expect(validateMappingParams({ ...ok, headerRow: 0 }).ok).toBe(false);
    expect(validateMappingParams({ ...ok, headerRow: 1.5 }).ok).toBe(false);
  });
});

describe('parseGenericTable', () => {
  const csv = [
    '交易日期,交易金额,收支,对方户名,摘要',
    '2024-01-05,¥99.00,支出,美团,午饭',
    '2024-01-07,100,收入,工资,发薪',
    '2024-01-08,8,退款,便利店,退货',
  ].join('\n');
  const mapping = {
    columnMapping: { date: '交易日期', amount: '交易金额', type: '收支', payer: '对方户名', remark: '摘要' },
    typeMapping: { 支出: 'EXPENSE', 收入: 'INCOME' },
    headerRow: 1,
  };

  it('按映射解析:金额清洗、类型值映射、交易方/备注落位', async () => {
    const r = await parseGenericTable(Buffer.from(csv, 'utf8'), 'bank.csv', mapping);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(3);
    expect(r.rows[0]).toMatchObject({ type: 'EXPENSE', amount: 99, accountName: '导入账户', payer: '美团', remark: '午饭' });
    expect(r.rows[1]).toMatchObject({ type: 'INCOME', amount: 100 });
    // 未写进 typeMapping 的「退款」无法被兜底正则识别 → UNKNOWN(进「需处理」而非报错)
    expect(r.rows[2].type).toBe('UNKNOWN');
  });

  it('列名在表头行不存在时返回含真实表头的错误(供助手自纠)', async () => {
    const r = await parseGenericTable(Buffer.from(csv, 'utf8'), 'bank.csv', {
      ...mapping,
      columnMapping: { ...mapping.columnMapping, amount: '金额' },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('amount');
      expect(r.error).toContain('交易日期');
    }
  });

  it('headerRow 越界报错并提示总行数', async () => {
    const r = await parseGenericTable(Buffer.from(csv, 'utf8'), 'bank.csv', { ...mapping, headerRow: 99 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('超出文件总行数 4');
  });

  it('headerRow 指向说明行 → 报列不存在并附该行真实内容;正确指定表头行可解析', async () => {
    const withPreamble = '说明行\n' + csv;
    const wrong = await parseGenericTable(Buffer.from(withPreamble, 'utf8'), 'bank.csv', { ...mapping, headerRow: 1 });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) {
      expect(wrong.error).toContain('不存在的列');
      expect(wrong.error).toContain('说明行');
    }
    const right = await parseGenericTable(Buffer.from(withPreamble, 'utf8'), 'bank.csv', { ...mapping, headerRow: 2 });
    expect(right.ok).toBe(true);
    if (right.ok) expect(right.rows).toHaveLength(3);
  });

  it('表头行之后没有数据行时报错(headerRow 指错位置)', async () => {
    const headerOnly = '交易日期,交易金额,收支';
    const r = await parseGenericTable(Buffer.from(headerOnly, 'utf8'), 'bank.csv', {
      columnMapping: { date: '交易日期', amount: '交易金额', type: '收支' },
      typeMapping: mapping.typeMapping,
      headerRow: 1,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('没有数据行');
  });

  it('日期与时间分两列: 拼接为完整日期时间(20261226 + 160434 → 16:04:34)', async () => {
    const csvWithTime = [
      '交易日期,交易时间,交易金额,交易摘要',
      '20261226,160434,-24.81,支付宝',
      '2026-12-25,9:30,-37.12,微信',
    ].join('\n');
    const r = await parseGenericTable(Buffer.from(csvWithTime, 'utf8'), 'bank.csv', {
      columnMapping: { date: '交易日期', time: '交易时间', amount: '交易金额', remark: '交易摘要' },
      typeMapping: {},
      headerRow: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.errors).toHaveLength(0);
    expect(r.rows.map(x => [x.date, x.type, x.amount])).toEqual([
      ['2026-12-26T16:04:34', 'EXPENSE', 24.81],
      ['2026-12-25T09:30:00', 'EXPENSE', 37.12],
    ]);
  });

  it('Excel 文件同样支持映射解析', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['交易日期', '交易金额', '收支'],
      ['2024-01-05', 20, '支出'],
    ]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const r = await parseGenericTable(buf, 'bill.xlsx', {
      columnMapping: { date: '交易日期', amount: '交易金额', type: '收支' },
      typeMapping: { 支出: 'EXPENSE' },
      headerRow: 1,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows[0]).toMatchObject({ type: 'EXPENSE', amount: 20, tags: ['导入', 'Excel'] });
  });

  it('无类型列: 按金额正负推断(负数=支出、正数=收入,金额取绝对值) + 紧凑日期', async () => {
    const noTypeCsv = [
      '交易日期,交易金额,摘要',
      '20260105,-24.81,消费',
      '20260106,+100.00,工资',
      '20260107,"(1,234.56)",括号负数',
      '20260108,"￥1,000.00",正数',
    ].join('\n');
    const r = await parseGenericTable(Buffer.from(noTypeCsv, 'utf8'), 'bank.csv', {
      columnMapping: { date: '交易日期', amount: '交易金额', remark: '摘要' },
      typeMapping: {},
      headerRow: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.errors).toHaveLength(0);
    expect(r.rows.map(x => [x.date.slice(0, 10), x.type, x.amount])).toEqual([
      ['2026-01-05', 'EXPENSE', 24.81],
      ['2026-01-06', 'INCOME', 100],
      ['2026-01-07', 'EXPENSE', 1234.56],
      ['2026-01-08', 'INCOME', 1000],
    ]);
  });

  it('无类型列 + fixedType: 整表固定类型(正数金额也按 fixedType)', async () => {
    const csv2 = ['日期,金额,摘要', '20260105,24.81,消费', '20260106,37.12,消费'].join('\n');
    const r = await parseGenericTable(Buffer.from(csv2, 'utf8'), 'bank.csv', {
      columnMapping: { date: '日期', amount: '金额', remark: '摘要' },
      typeMapping: {},
      headerRow: 1,
      fixedType: 'EXPENSE',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.map(x => [x.type, x.amount])).toEqual([['EXPENSE', 24.81], ['EXPENSE', 37.12]]);
  });

  it('双语表头(相邻中英文两行)与跨页重复表头行都被过滤', async () => {
    const bilingual = [
      'Date,Currency,Amount',
      '日期,货币,金额',
      '2026-12-01,CNY,-10',
      'Date,Currency,Amount',
      '日期,货币,金额',
      '2026-12-02,CNY,-20',
    ].join('\n');
    const a = await analyzeGenericTable(Buffer.from(bilingual, 'utf8'), 'bank.csv');
    expect(a.headerRow).toBe(1);
    expect(a.headers).toEqual(['Date', 'Currency', 'Amount']);
    expect(a.totalRows).toBe(2);
    const r = await parseGenericTable(Buffer.from(bilingual, 'utf8'), 'bank.csv', {
      columnMapping: { date: 'Date', amount: 'Amount' },
      typeMapping: {},
      headerRow: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.errors).toHaveLength(0);
    expect(r.rows.map(x => [x.date.slice(0, 10), x.type, x.amount])).toEqual([
      ['2026-12-01', 'EXPENSE', 10],
      ['2026-12-02', 'EXPENSE', 20],
    ]);
  });

  it('analyze: 伪类型列(取值非收支方向)且金额带正负号时不给 type 建议', async () => {
    const csv2 = [
      'Date,Currency,Transaction Amount,Transaction Type,Counter Party',
      '2026-12-01,CNY,-17.50,快捷支付,上海拉扎斯信息科技有限公司',
      '2026-12-02,CNY,284.50,银联代付,群接龙',
    ].join('\n');
    const a = await analyzeGenericTable(Buffer.from(csv2, 'utf8'), 'cmb.csv');
    expect(a.autoSuggestedMapping.columnMapping.date).toBe('Date');
    expect(a.autoSuggestedMapping.columnMapping.amount).toBe('Transaction Amount');
    expect(a.autoSuggestedMapping.columnMapping.type).toBeUndefined();
    expect(a.autoSuggestedMapping.typeMapping).toEqual({});
  });

  it('金额格式兼容: 货币符号/全角/尾随负号/空括号等', async () => {
    const csv3 = ['日期,金额', '20260105,"1,234.56"', '20260106,"-￥２４.８１"', '20260107,37.12-'].join('\n');
    const r = await parseGenericTable(Buffer.from(csv3, 'utf8'), 'bank.csv', {
      columnMapping: { date: '日期', amount: '金额' },
      typeMapping: {},
      headerRow: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.map(x => [x.type, x.amount])).toEqual([
      ['INCOME', 1234.56],
      ['EXPENSE', 24.81],
      ['EXPENSE', 37.12],
    ]);
  });
});

// ============ PDF 表格导入(文字层 PDF) ============

describe('PDF 表格:文字层抽取 + 映射解析', () => {
  /**
   * 构造带文字层的极简 PDF(Helvetica,仅 ASCII):每个单元格用独立 BT/Td/Tj 定位,
   * 用于验证「按坐标聚行、按列间隙切单元格」的抽取逻辑。
   */
  const makePdf = (pages: string[][][]): Buffer => {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const objects: string[] = [];
    const fontObjNum = 3 + pages.length * 2;
    objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
    objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
    pages.forEach((rows, pi) => {
      const pageNum = 3 + pi * 2;
      const contentNum = pageNum + 1;
      let content = '';
      rows.forEach((cells, r) => {
        const y = 760 - r * 20;
        cells.forEach((cell, c) => {
          const x = 40 + c * 110;
          if (cell) content += `BT /F1 10 Tf ${x} ${y} Td (${esc(cell)}) Tj ET\n`;
        });
      });
      objects[pageNum] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentNum} 0 R >>`;
      objects[contentNum] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
    });
    objects[fontObjNum] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    for (let i = 1; i < objects.length; i++) {
      offsets[i] = Buffer.byteLength(pdf);
      pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
    }
    const xrefPos = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < objects.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1');
  };

  const pdfMapping = {
    columnMapping: { date: 'Date', amount: 'Amount', type: 'Type', remark: 'Remark' },
    typeMapping: { EXPENSE: 'EXPENSE', INCOME: 'INCOME' },
    headerRow: 1,
  };

  it('按扩展名或文件头识别 PDF', () => {
    expect(isPdfFile(Buffer.alloc(0), 'bill.pdf')).toBe(true);
    expect(isPdfFile(Buffer.from('%PDF-1.4\n...', 'latin1'), 'noext')).toBe(true);
    expect(isPdfFile(Buffer.from('日期,金额,类型', 'utf8'), 'bill.csv')).toBe(false);
  });

  it('analyzeGenericTable:从 PDF 文字坐标还原表头/样例行/列取值', async () => {
    const pdf = makePdf([[
      ['Date', 'Amount', 'Type', 'Remark'],
      ['2024-01-05', '99.00', 'EXPENSE', 'lunch'],
      ['2024-01-06', '12.50', 'EXPENSE', 'metro'],
    ]]);
    const a = await analyzeGenericTable(pdf, 'bill.pdf');
    expect(a.headerRow).toBe(1);
    expect(a.headers).toEqual(['Date', 'Amount', 'Type', 'Remark']);
    expect(a.totalRows).toBe(2);
    expect(a.sampleRows[0]).toEqual({ Date: '2024-01-05', Amount: '99.00', Type: 'EXPENSE', Remark: 'lunch' });
    expect(a.columns.find(c => c.header === 'Type')).toMatchObject({ distinctCount: 1, samples: ['EXPENSE'] });
    expect(a.autoSuggestedMapping.columnMapping).toMatchObject({ date: 'Date', amount: 'Amount', type: 'Type' });
  });

  it('parseGenericTable:按映射解析 PDF 流水,tag 标记为 PDF', async () => {
    const pdf = makePdf([[
      ['Date', 'Amount', 'Type', 'Remark'],
      ['2024-01-05', '99.00', 'EXPENSE', 'lunch'],
      ['2024-01-06', '12.50', 'INCOME', 'refund'],
    ]]);
    const r = await parseGenericTable(pdf, 'bill.pdf', pdfMapping);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ type: 'EXPENSE', amount: 99, remark: 'lunch', tags: ['导入', 'PDF'] });
    expect(r.rows[1]).toMatchObject({ type: 'INCOME', amount: 12.5 });
    expect(r.errors).toHaveLength(0);
  });

  it('多页 PDF:跨页重复的表头行被过滤,不产生解析错误', async () => {
    const header = ['Date', 'Amount', 'Type', 'Remark'];
    const pdf = makePdf([
      [header, ['2024-01-05', '99.00', 'EXPENSE', 'page1-a'], ['2024-01-06', '12.50', 'EXPENSE', 'page1-b']],
      [header, ['2024-01-07', '30.00', 'INCOME', 'page2-a']],
    ]);
    const a = await analyzeGenericTable(pdf, 'bill.pdf');
    expect(a.totalRows).toBe(3);
    const r = await parseGenericTable(pdf, 'bill.pdf', pdfMapping);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(3);
    expect(r.errors).toHaveLength(0);
    expect(r.rows[2]).toMatchObject({ type: 'INCOME', amount: 30, remark: 'page2-a' });
  });

  it('无文字层(扫描件)PDF → 明确报错提示暂不支持', async () => {
    const scanned = makePdf([[]]);
    await expect(analyzeGenericTable(scanned, 'scan.pdf')).rejects.toThrow('未从 PDF 中提取到文字内容');
  });

  it('PDF 折行续行按列合并 + 缺列不左移 + 无类型列按金额正负推断', async () => {
    // 用显式坐标构造一页:第一行对方/备注折到下一紧凑行;第二行无备注列;紧凑日期 + 正负号金额
    const pageItems = (rows: { str: string; x: number; y: number }[][]): Buffer => {
      const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
      let content = '';
      for (const row of rows) for (const it of row) content += `BT /F1 10 Tf ${it.x} ${it.y} Td (${esc(it.str)}) Tj ET\n`;
      const objects: string[] = [];
      objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
      objects[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
      objects[3] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>';
      objects[4] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
      objects[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
      let pdf = '%PDF-1.4\n';
      const offsets: number[] = [];
      for (let i = 1; i < objects.length; i++) {
        offsets[i] = Buffer.byteLength(pdf);
        pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
      }
      const xrefPos = Buffer.byteLength(pdf);
      pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
      for (let i = 1; i < objects.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
      pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
      return Buffer.from(pdf, 'latin1');
    };
    const pdf = pageItems([
      [{ str: 'Date', x: 20, y: 100 }, { str: 'Amount', x: 120, y: 100 }, { str: 'Payer', x: 260, y: 100 }, { str: 'Remark', x: 360, y: 100 }],
      [{ str: '20260105', x: 20, y: 80 }, { str: '-24.81', x: 120, y: 80 }, { str: 'Shanghai Rui', x: 260, y: 80 }, { str: 'refund-a', x: 360, y: 80 }],
      [{ str: 'Co Ltd', x: 260, y: 72 }, { str: 'note-b', x: 360, y: 72 }],
      [{ str: '20260106', x: 20, y: 55 }, { str: '+100.00', x: 120, y: 55 }, { str: 'Huide', x: 260, y: 55 }],
    ]);
    const r = await parseGenericTable(pdf, 'bill.pdf', {
      columnMapping: { date: 'Date', amount: 'Amount', payer: 'Payer', remark: 'Remark' },
      typeMapping: {},
      headerRow: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.errors).toHaveLength(0);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ type: 'EXPENSE', amount: 24.81, payer: 'Shanghai Rui Co Ltd', remark: 'refund-a note-b' });
    expect(r.rows[1]).toMatchObject({ type: 'INCOME', amount: 100, payer: 'Huide' });
    expect(r.rows[0].date.slice(0, 10)).toBe('2026-01-05');
  });
});
