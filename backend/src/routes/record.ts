import type {FastifyInstance} from 'fastify'
import {prisma} from '../app.js'
import {authenticate, assertIsMember} from '../middleware/auth.js'
import {
    createRecordSchema,
    updateRecordSchema,
    listRecordsSchema,
    calendarQuerySchema,
    categorySummarySchema,
    monthlyTrendSchema,
    categoryTrendSchema,
    groupSummarySchema
} from '../schemas/record.js'
import {z} from 'zod'
import {zSchema} from '../lib/schema-helpers.js'
import {patchRequestContext} from '../lib/request-context.js'
import {softDeleteMany, softDeleteUpdate} from '../services/soft-delete.js'
import {buildDuplicateKey, normalizeRecordType, planDuplicateMerge, matchesDedupScope, DEDUP_DATE_PRECISIONS, RECORD_TYPES} from '@homibook/core'
import type {DedupMatchFields, DedupScopeFilter, DuplicateMergePatch, DuplicateMergeRecord} from '@homibook/core'
import path from 'path'
import fs from 'fs'
import {randomUUID} from 'crypto'
import {buildRecordWhere, formatRecord, computeBalance, refreshAccountBalance} from '../services/record.js'
import {attachmentIdsOfRecords, cleanupOrphanAttachments} from '../services/attachment.js'
import {matchGroupsForAnchor, matchOffsetGroups} from '../services/offset-match.js'
import {textSimilarity} from '../services/text-similarity.js'
import {monthKey, dateKey, dayStart, dayEnd, parseDayStart, dateTimeKey} from '../lib/date-time.js'

const RECORD_INCLUDE = {
    account: {select: {id: true, name: true, type: true}},
    fromAccount: {select: {id: true, name: true}},
    toAccount: {select: {id: true, name: true}},
    owner: {select: {id: true, nickname: true, username: true, email: true}},
    recordAttachments: {select: {id: true, path: true, originalFilename: true}},
} as const

/**
 * 去重匹配字段:detect-duplicates 与 merge-duplicates 共用同一份(字段漂移会让「检测出来的组」和「合并时校验的组」对不上)。
 * 值域取自 core,别在这里手抄枚举。
 */
const dedupMatchFieldsSchema = z.object({
    date: z.enum(DEDUP_DATE_PRECISIONS).nullable(),
    type: z.boolean(),
    accountId: z.boolean(),
    payer: z.boolean(),
    amount: z.boolean(),
    ownerId: z.boolean(),
})

/**
 * 检测**范围**筛选(可选):只把命中的流水拿去做分组 —— 与 matchFields(怎么算同一笔)独立。
 * 判定逻辑在 core 的 matchesDedupScope(日期按本地日、金额按绝对值),服务端不另写一套。
 * 值域取自 core,别在这里手抄枚举。
 */
const dedupScopeFilterSchema = z.object({
    dateFrom: z.string().nullable().optional(),
    dateTo: z.string().nullable().optional(),
    types: z.array(z.enum(RECORD_TYPES)).optional(),
    amountMin: z.number().nullable().optional(),
    amountMax: z.number().nullable().optional(),
})

/** 单次合并请求的组数上限(前端分片提交;再大单事务会太重) */
const MAX_MERGE_GROUPS = 200

/** 合并选择:账户 / 分类的值必须是组内真实出现过的(server 逐项校验);文本字段由用户负责,只限长 */
const mergeChoicesSchema = z.object({
    accountId: z.string().nullable().optional(),
    categoryCode: z.string().nullable().optional(),
    remarkFrom: z.string().optional(),
    // 「合并结果」面板里直接编辑的文本字段(备注拼接结果、交易方):自由文本,不走「必须是组内值」的校验
    remarkText: z.string().max(500).optional(),
    payerText: z.string().max(200).optional(),
})

/** prisma 记录 → core 的合并入参(tags 在库里是 JSON 字符串) */
function toMergeRecord(r: any): DuplicateMergeRecord {
    return {
        id: r.id,
        accountId: r.accountId,
        fromAccountId: r.fromAccountId,
        toAccountId: r.toAccountId,
        categoryCode: r.categoryCode,
        payer: r.payer,
        remark: r.remark,
        tags: JSON.parse(r.tags || '[]') as string[],
        attachments: r.recordAttachments,
        type: r.type,
    }
}

export async function recordRoutes(app: FastifyInstance) {
    app.addHook('onRequest', authenticate)

    // 列表查询（分页 + 筛选）
    app.get('/', {
        schema: {
            description: '分页查询记录列表，支持多条件筛选',
            tags: ['记录'],
            querystring: zSchema(listRecordsSchema),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'object',
                    description: '分页记录列表',
                    properties: {
                        records: {type: 'array', description: '记录列表', items: {type: 'object'}},
                        total: {type: 'number', description: '总记录数'},
                        page: {type: 'number', description: '当前页码'},
                        pageSize: {type: 'number', description: '每页条数'},
                        totalPages: {type: 'number', description: '总页数'}
                    }
                }
            },
        },
    }, async (req, reply) => {
        const parsed = listRecordsSchema.safeParse(req.query)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const {bookId, page, pageSize, ...filter} = parsed.data
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        // 列表默认展示全部流水(含已平账);offsetState 由用户显式筛选
        const where = buildRecordWhere(bookId, filter, {includeOffsetDefault: true})

        const [records, total] = await Promise.all([
            prisma.record.findMany({
                where,
                include: RECORD_INCLUDE,
                orderBy: [{date: 'desc'}, {createdAt: 'desc'}],
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            prisma.record.count({where}),
        ])

        return {
            records: records.map(formatRecord),
            total,
            page,
            pageSize,
            totalPages: Math.ceil(total / pageSize),
        }
    })

    // 汇总统计（与列表查询共用相同的筛选条件）
    app.get('/summary', {
        schema: {
            description: '记录汇总统计（收入/支出/转账/净收入）',
            tags: ['记录'],
            querystring: zSchema(listRecordsSchema),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'object',
                    description: '收支汇总',
                    properties: {
                        income: { type: 'number', description: '总收入' },
                        expense: { type: 'number', description: '总支出' },
                        transfer: { type: 'number', description: '总转账金额' },
                        netIncome: { type: 'number', description: '净收入（收入-支出）' },
                    },
                },
            },
        },
    }, async (req, reply) => {
        const parsed = listRecordsSchema.safeParse(req.query)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const {bookId, type, ...filter} = parsed.data
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const typeFilter: string[] | null = type
            ? type.split(',').map((s: string) => s.trim()).filter(Boolean)
            : null

        const where = buildRecordWhere(bookId, filter)
        const shouldAgg = (recordType: string) => !typeFilter || typeFilter.includes(recordType)

        const [income, expense, transfer] = await Promise.all([
            shouldAgg('INCOME')
                ? prisma.record.aggregate({
                    where: {...where, type: 'INCOME'},
                    _sum: {amount: true}
                }).then(r => r._sum.amount ?? 0)
                : Promise.resolve(0),
            shouldAgg('EXPENSE')
                ? prisma.record.aggregate({
                    where: {...where, type: 'EXPENSE'},
                    _sum: {amount: true}
                }).then(r => r._sum.amount ?? 0)
                : Promise.resolve(0),
            shouldAgg('TRANSFER')
                ? prisma.record.aggregate({
                    where: {...where, type: 'TRANSFER'},
                    _sum: {amount: true}
                }).then(r => r._sum.amount ?? 0)
                : Promise.resolve(0),
        ])

        return {income, expense, transfer, netIncome: income - expense}
    })

    // 获取记录标签列表（用于筛选器下拉）
    app.get('/tags', {
        schema: {
            description: '获取账本下所有记录的标签',
            tags: ['记录'],
            querystring: zSchema(z.object({bookId: z.string()})),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'array',
                    description: '标签列表',
                    items: { type: 'string' },
                },
            },
        },
    }, async (req, reply) => {
        const {bookId} = req.query as { bookId?: string }
        if (!bookId) return reply.status(400).send({message: '缺少 bookId 参数'})

        const userId = (req as any).user.id as string
        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const records = await prisma.record.findMany({
            where: {accountBookId: bookId},
            select: {tags: true},
        })

        const tagSet = new Set<string>()
        for (const r of records) {
            try {
                const parsed = JSON.parse(r.tags)
                if (Array.isArray(parsed)) {
                    for (const t of parsed) {
                        if (typeof t === 'string') tagSet.add(t)
                    }
                }
            } catch { /* skip malformed */
            }
        }

        return Array.from(tagSet).sort()
    })

    // 日历聚合：按天汇总当月收支
    app.get('/calendar', {
        schema: {
            description: '获取月视图每日汇总',
            tags: ['记录'],
            querystring: zSchema(calendarQuerySchema),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'array',
                    description: '每日汇总列表',
                    items: {
                        type: 'object',
                        properties: {
                            date: { type: 'string', description: '日期 (YYYY-MM-DD)' },
                            income: { type: 'number', description: '当日收入' },
                            expense: { type: 'number', description: '当日支出' },
                            transfer: { type: 'number', description: '当日转账金额' },
                            count: { type: 'number', description: '当日记录数量' },
                        },
                    },
                },
            },
        },
    }, async (req, reply) => {
        const parsed = calendarQuerySchema.safeParse(req.query)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const {bookId, year, month} = parsed.data
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        // 本地月边界:月内交易含本地凌晨(服务器若跑 UTC 则属前一日)的记录
        const mm = String(month).padStart(2, '0')
        const lastDay = new Date(year, month, 0).getDate()
        const start = dayStart(`${year}-${mm}-01`)
        const end = dayEnd(`${year}-${mm}-${String(lastDay).padStart(2, '0')}`)

        const records = await prisma.record.findMany({
            // 已平账不计入月度趋势(与 /summary 同口径)
            where: {accountBookId: bookId, date: {gte: start, lte: end}, offsetAt: null},
            select: {type: true, amount: true, date: true},
        })

        const dayMap: Record<string, { income: number; expense: number; transfer: number; count: number }> = {}
        for (const r of records) {
            const day = dateKey(r.date)
            if (!dayMap[day]) dayMap[day] = {income: 0, expense: 0, transfer: 0, count: 0}
            dayMap[day].count++
            if (r.type === 'INCOME') dayMap[day].income += r.amount
            else if (r.type === 'EXPENSE') dayMap[day].expense += r.amount
            else if (r.type === 'TRANSFER') dayMap[day].transfer += r.amount
        }

        const daysInMonth = new Date(year, month, 0).getDate()
        const result = []
        for (let d = 1; d <= daysInMonth; d++) {
            const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
            result.push({
                date: dateStr,
                income: dayMap[dateStr]?.income ?? 0,
                expense: dayMap[dateStr]?.expense ?? 0,
                transfer: dayMap[dateStr]?.transfer ?? 0,
                count: dayMap[dateStr]?.count ?? 0,
            })
        }

        return result
    })

    // 分类汇总：按分类统计金额，用于饼图
    app.get('/category-summary', {
        schema: {
            description: '分类汇总（饼图数据）',
            tags: ['记录'],
            querystring: zSchema(categorySummarySchema),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'array',
                    description: '分类汇总列表',
                    items: {
                        type: 'object',
                        properties: {
                            categoryCode: { type: ['string', 'null'], description: '分类编码' },
                            categoryName: { type: 'string', description: '分类名称' },
                            amount: { type: 'number', description: '金额' },
                            type: { type: 'string', description: '类型' },
                        },
                    },
                },
            },
        },
    }, async (req, reply) => {
        const parsed = categorySummarySchema.safeParse(req.query)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const {bookId, type, ...filter} = parsed.data
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const typeFilter: string[] | null = type
            ? type.split(',').map((s: string) => s.trim()).filter(Boolean)
            : null

        const where = buildRecordWhere(bookId, filter)
        if (typeFilter) {
            if (typeFilter.length === 1) (where as any).type = typeFilter[0]
            else (where as any).type = {in: typeFilter}
        }

        const records = await prisma.record.findMany({
            where,
            select: {amount: true, categoryCode: true, type: true},
        })

        const categoryMap: Record<string, { amount: number; type: string }> = {}
        for (const r of records) {
            const key = r.categoryCode || '__uncategorized__'
            if (!categoryMap[key]) categoryMap[key] = {amount: 0, type: r.type}
            categoryMap[key].amount += r.amount
        }

        const allCodes = Object.keys(categoryMap).filter((k) => k !== '__uncategorized__')
        const dictionaries = allCodes.length > 0
            ? await prisma.dictionary.findMany({
                where: {code: {in: allCodes}},
                select: {code: true, label: true},
            })
            : []

        const codeLabelMap: Record<string, string> = {}
        for (const d of dictionaries) {
            if (!codeLabelMap[d.code]) codeLabelMap[d.code] = d.label
        }

        return Object.entries(categoryMap).map(([code, data]) => ({
            categoryCode: code === '__uncategorized__' ? null : code,
            categoryName: code === '__uncategorized__' ? '未分类' : (codeLabelMap[code] || code),
            amount: data.amount,
            type: data.type,
        }))
    })

    // 月度趋势：按月份汇总收支
    app.get('/monthly-trend', {
        schema: {
            description: '月度收支趋势',
            tags: ['记录'],
            querystring: zSchema(monthlyTrendSchema),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'array',
                    description: '月度趋势数据列表',
                    items: {
                        type: 'object',
                        properties: {
                            month: { type: 'string', description: '月份 (YYYY-MM)' },
                            income: { type: 'number', description: '当月收入' },
                            expense: { type: 'number', description: '当月支出' },
                        },
                    },
                },
            },
        },
    }, async (req, reply) => {
        const parsed = monthlyTrendSchema.safeParse(req.query)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const {bookId, dateFrom, dateTo, ...filter} = parsed.data
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const where = buildRecordWhere(bookId, {...filter, dateFrom, dateTo})
        ;(where as any).type = {in: ['INCOME', 'EXPENSE']}

        const records = await prisma.record.findMany({
            where,
            select: {amount: true, type: true, date: true},
            orderBy: {date: 'asc'},
        })

        const monthMap: Record<string, { income: number; expense: number }> = {}
        for (const r of records) {
            const month = monthKey(r.date)
            if (!monthMap[month]) monthMap[month] = {income: 0, expense: 0}
            if (r.type === 'INCOME') monthMap[month].income += r.amount
            else if (r.type === 'EXPENSE') monthMap[month].expense += r.amount
        }

        if (dateFrom && dateTo) {
            // 以本地月份键填充空月(与分桶口径一致,原实现 UTC 分桶 + 服务器本地 cursor 混用)
            let [y, m] = monthKey(new Date(dateFrom)).split('-').map(Number)
            const [ey, em] = monthKey(new Date(dateTo)).split('-').map(Number)
            while (y < ey || (y === ey && m <= em)) {
                const month = `${y}-${String(m).padStart(2, '0')}`
                if (!monthMap[month]) monthMap[month] = {income: 0, expense: 0}
                m += 1
                if (m > 12) { m = 1; y += 1 }
            }
        }

        return Object.entries(monthMap)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, data]) => ({month, ...data}))
    })

    // 分类趋势：按时间周期 + 分类维度聚合，用于堆叠柱状图
    app.get('/category-trend', {
        schema: {
            description: '分类趋势（按时间维度）',
            tags: ['记录'],
            querystring: zSchema(categoryTrendSchema),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'object',
                    description: '分类趋势数据',
                    properties: {
                        periods: { type: 'array', description: '时间周期列表', items: { type: 'string' } },
                        categories: {
                            type: 'array',
                            description: '分类数据列表',
                            items: {
                                type: 'object',
                                properties: {
                                    code: { type: ['string', 'null'], description: '分类编码' },
                                    name: { type: 'string', description: '分类名称' },
                                    data: { type: 'array', description: '各时间周期的金额', items: { type: 'number' } },
                                },
                            },
                        },
                    },
                },
            },
        },
    }, async (req, reply) => {
        const parsed = categoryTrendSchema.safeParse(req.query)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const {bookId, type, granularity, year, month, dateFrom, dateTo, ...filter} = parsed.data
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const typeFilter = type.split(',').map((s: string) => s.trim()).filter(Boolean)
        const where = buildRecordWhere(bookId, {...filter, dateFrom, dateTo})
        ;(where as any).type = typeFilter.length === 1 ? typeFilter[0] : {in: typeFilter}

        if (!dateFrom && !dateTo) {
            if (granularity === 'monthly' && year) {
                (where as any).date = {
                    gte: dayStart(`${year}-01-01`),
                    lte: dayEnd(`${year}-12-31`),
                }
            } else if (month && year) {
                const mm = String(month).padStart(2, '0')
                const lastDay = new Date(year, month, 0).getDate()
                ;(where as any).date = {
                    gte: dayStart(`${year}-${mm}-01`),
                    lte: dayEnd(`${year}-${mm}-${String(lastDay).padStart(2, '0')}`),
                }
            }
        }

        const records = await prisma.record.findMany({
            where,
            select: {amount: true, categoryCode: true, date: true},
            orderBy: {date: 'asc'},
        })

        const periodKey = granularity === 'monthly'
            ? (d: Date) => monthKey(d)
            : (d: Date) => dateKey(d)

        const periodMap: Record<string, Record<string, number>> = {}
        const allCategories = new Set<string>()

        for (const r of records) {
            const period = periodKey(new Date(r.date))
            const cat = r.categoryCode || '__uncategorized__'
            allCategories.add(cat)
            if (!periodMap[period]) periodMap[period] = {}
            periodMap[period][cat] = (periodMap[period][cat] || 0) + r.amount
        }

        const catCodes = Array.from(allCategories).filter((c) => c !== '__uncategorized__')
        const dictionaries = catCodes.length > 0
            ? await prisma.dictionary.findMany({where: {code: {in: catCodes}}, select: {code: true, label: true}})
            : []
        const labelMap: Record<string, string> = {}
        for (const d of dictionaries) labelMap[d.code] = d.label

        const periods: string[] = []
        if (dateFrom || dateTo) {
            const keys = Object.keys(periodMap).sort()
            periods.push(...keys)
        } else if (granularity === 'monthly' && year) {
            for (let m = 0; m < 12; m++) {
                periods.push(`${year}-${String(m + 1).padStart(2, '0')}`)
            }
        } else if (month && year) {
            const daysInMonth = new Date(year, month, 0).getDate()
            for (let d = 1; d <= daysInMonth; d++) {
                periods.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
            }
        } else {
            periods.push(...Object.keys(periodMap).sort())
        }

        const catList = Array.from(allCategories).sort()

        return {
            periods,
            categories: catList.map((code) => ({
                code: code === '__uncategorized__' ? null : code,
                name: code === '__uncategorized__' ? '未分类' : (labelMap[code] || code),
                data: periods.map((p) => periodMap[p]?.[code] || 0),
            })),
        }
    })

    // 分组汇总：按指定维度聚合
    app.get('/group-summary', {
        schema: {
            description: '按维度分组汇总',
            tags: ['记录'],
            querystring: zSchema(groupSummarySchema),
        },
        config: {
            swaggerResponse: {
                200: {
                    type: 'array',
                    description: '分组汇总列表',
                    items: {
                        type: 'object',
                        properties: {
                            key: { type: 'string', description: '分组键' },
                            label: { type: 'string', description: '分组标签' },
                            amount: { type: 'number', description: '分组金额' },
                        },
                    },
                },
            },
        },
    }, async (req, reply) => {
        const parsed = groupSummarySchema.safeParse(req.query)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const {bookId, type, groupBy, ...filter} = parsed.data
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const where = buildRecordWhere(bookId, filter)
        ;(where as any).type = type

        const records = await prisma.record.findMany({
            where,
            select: {amount: true, categoryCode: true, ownerId: true, accountId: true},
        })

        const groupMap: Record<string, number> = {}
        for (const r of records) {
            let key: string
            if (groupBy === 'category') {
                key = r.categoryCode || '__uncategorized__'
            } else if (groupBy === 'ownerId') {
                key = r.ownerId
            } else {
                key = r.accountId
            }
            groupMap[key] = (groupMap[key] || 0) + r.amount
        }

        const keys = Object.keys(groupMap)
        let labelMap: Record<string, string> = {}

        if (groupBy === 'category') {
            const catCodes = keys.filter((k) => k !== '__uncategorized__')
            if (catCodes.length > 0) {
                const dicts = await prisma.dictionary.findMany({
                    where: {code: {in: catCodes}},
                    select: {code: true, label: true},
                })
                for (const d of dicts) labelMap[d.code] = d.label
            }
            labelMap['__uncategorized__'] = '未分类'
        } else if (groupBy === 'ownerId') {
            const users = await prisma.user.findMany({
                where: {id: {in: keys}},
                select: {id: true, nickname: true, email: true},
            })
            for (const u of users) labelMap[u.id] = u.nickname || u.email || u.id
        } else {
            const accts = await prisma.account.findMany({
                where: {id: {in: keys}},
                select: {id: true, name: true, ownerId: true, owner: {select: {nickname: true, email: true}}},
            })
            // 多归属人账本下同名账户要用归属人区分(与前端 accountLabel 同口径)
            const multiOwner = new Set(accts.map((a) => a.ownerId)).size > 1
            for (const a of accts) {
                const ownerName = a.owner?.nickname || a.owner?.email
                labelMap[a.id] = multiOwner && ownerName ? `${a.name} · ${ownerName}` : a.name
            }
        }

        return Object.entries(groupMap).map(([key, amount]) => ({
            key,
            label: labelMap[key] || key,
            amount,
        }))
    })

    // 创建流水
    app.post('/', {
        schema: {
            description: '创建记录，自动刷新账户余额',
            tags: ['记录'],
            body: zSchema(createRecordSchema),
        },
    }, async (req, reply) => {
        const parsed = createRecordSchema.safeParse(req.body)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const userId = (req as any).user.id as string
        const data = parsed.data

        try {
            await assertIsMember(data.accountBookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        if (data.type === 'TRANSFER') {
            if (!data.fromAccountId || !data.toAccountId) {
                return reply.status(400).send({message: '转账记录需要填写源账户和目标账户'})
            }
            // 转账账户必须属于当前账本
            const transferAccounts = await prisma.account.findMany({
                where: {id: {in: [data.fromAccountId, data.toAccountId]}},
                select: {id: true, accountBookId: true},
            })
            if (transferAccounts.length !== 2 || transferAccounts.some(a => a.accountBookId !== data.accountBookId)) {
                return reply.status(400).send({message: '转账账户不存在或不属于当前账本'})
            }
        }

        if (data.type === 'EXPENSE') {
            const account = await prisma.account.findUnique({where: {id: data.accountId}})
            if (account?.type === 'CREDIT_CARD') {
                const {balance} = await computeBalance(data.accountId)
                if (balance - data.amount < -account.initialBalance) {
                    return reply.status(400).send({message: '信用卡余额不能超限'})
                }
            }
        }

        const record = await prisma.record.create({
            data: {
                accountBookId: data.accountBookId,
                type: data.type,
                amount: data.amount,
                date: parseDayStart(data.date),
                remark: data.remark,
                tags: JSON.stringify(data.tags ?? []),
                recordAttachments: {
                    connect: (data.attachmentIds ?? []).map((id: string) => ({id})),
                },
                // 转账的 accountId 以 fromAccountId 为准(与 create_record 同口径):
                // accountId 是记账归属账户,余额/筛选/汇总都按它算,不能被传成转入账户
                accountId: data.type === 'TRANSFER' && data.fromAccountId ? data.fromAccountId : data.accountId,
                fromAccountId: data.fromAccountId,
                toAccountId: data.toAccountId,
                categoryCode: data.categoryCode,
                payer: data.payer,
                ownerId: data.ownerId || userId,
            },
            include: RECORD_INCLUDE,
        })

        const affectedAccounts = [data.accountId, data.fromAccountId, data.toAccountId].filter(Boolean) as string[]
        for (const accId of [...new Set(affectedAccounts)]) {
            await refreshAccountBalance(accId)
        }

        return formatRecord(record)
    })

    // 批量更新
    app.patch('/batch', {
        schema: {
            description: '批量更新记录',
            tags: ['记录'],
            body: zSchema(z.object({ids: z.array(z.string()).min(1), data: z.object({}).passthrough()})),
        },
    }, async (req, reply) => {
        const {ids, data} = req.body as { ids: string[]; data: Record<string, any> }
        if (!ids?.length) return reply.status(400).send({message: '请选择要更新的记录'})

        const userId = (req as any).user.id as string

        const records = await prisma.record.findMany({
            where: {id: {in: ids}},
            select: {id: true, accountBookId: true, type: true, accountId: true, fromAccountId: true, toAccountId: true},
        })
        if (records.length === 0) return reply.status(404).send({message: '记录不存在'})

        const bookIds = new Set(records.map(r => r.accountBookId))
        for (const bookId of bookIds) {
            try {
                await assertIsMember(bookId, userId)
            } catch (e: any) {
                return reply.status(e.statusCode || 403).send({message: e.message})
            }
        }

        const parsed = updateRecordSchema.safeParse(data)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }

        const updateData: any = {...parsed.data}
        delete updateData.attachmentIds
        if (updateData.tags) updateData.tags = JSON.stringify(updateData.tags)
        if (updateData.date) updateData.date = parseDayStart(updateData.date)
        // ownerId 非空：前端选「本人（默认）」传 null，落回当前用户
        // （null 会让 Prisma updateMany 的 unchecked 输入校验失败，进而报 accountId 未知字段）
        if (updateData.ownerId === null) updateData.ownerId = userId

        // 转账的 accountId 必须跟着 fromAccountId（与单条更新同口径）
        if (updateData.fromAccountId && (updateData.type === 'TRANSFER' || (!updateData.type && records.every(r => r.type === 'TRANSFER')))) {
            updateData.accountId = updateData.fromAccountId
        }

        // 目标账户必须属于这些记录所在的账本
        const targetAccounts = [...new Set([updateData.accountId, updateData.fromAccountId, updateData.toAccountId].filter(Boolean) as string[])]
        if (targetAccounts.length > 0) {
            const accounts = await prisma.account.findMany({
                where: {id: {in: targetAccounts}},
                select: {id: true, accountBookId: true},
            })
            if (accounts.length !== targetAccounts.length || accounts.some(a => !bookIds.has(a.accountBookId))) {
                return reply.status(400).send({message: '账户不存在或不属于当前账本'})
            }
        }

        // 批量编辑：同一批次号归组操作日志
        patchRequestContext({batchId: randomUUID()})
        const result = await prisma.record.updateMany({
            where: {id: {in: ids}, deletedAt: null},
            data: updateData,
        })

        const affectedAccounts = new Set<string>(targetAccounts)
        for (const r of records) {
            if (r.accountId) affectedAccounts.add(r.accountId)
            if (r.fromAccountId) affectedAccounts.add(r.fromAccountId)
            if (r.toAccountId) affectedAccounts.add(r.toAccountId)
        }
        for (const accId of affectedAccounts) await refreshAccountBalance(accId)

        return {success: true, updated: result.count}
    })

    // 检测重复记录
    app.post('/detect-duplicates', {
        schema: {
            description: '检测重复流水记录，按可配置字段分组',
            tags: ['记录'],
            body: zSchema(z.object({
                bookId: z.string().min(1),
                matchFields: dedupMatchFieldsSchema,
                /** 备注相似度阈值(0~1);<=0 不启用,启用后组内与首条不相似的记录会被剔出该组 */
                minRemarkSimilarity: z.number().min(0).max(1).optional(),
                // 检测范围筛选(可选):只把命中的流水拿去做分组
                filters: dedupScopeFilterSchema.optional(),
            })),
        },
    }, async (req, reply) => {
        const {bookId, matchFields, filters, minRemarkSimilarity} = req.body as {
            bookId: string
            matchFields: {
                date: 'exact' | 'minute' | 'date' | null;
                type: boolean;
                accountId: boolean;
                payer: boolean;
                amount: boolean;
                ownerId: boolean;
            }
            filters?: Partial<DedupScopeFilter>
            minRemarkSimilarity?: number
        }
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const allRecords = await prisma.record.findMany({
            // 已平账不参与重复检测:否则「购物 + 退款」这类已处理过的记录还会被反复提示合并
            where: {accountBookId: bookId, offsetAt: null},
            include: RECORD_INCLUDE,
            orderBy: {date: 'asc'},
        })

        // 范围筛选:先按条件缩小参与检测的流水集合。
        // 只影响「在哪些流水里找」,不改分组判定 —— 因此 merge-duplicates 的组校验不受影响。
        const records = allRecords.filter(r => matchesDedupScope(r, filters))

        const groups = new Map<string, typeof records>()

        for (const r of records) {
            // 分组 key 由 core 统一契约构造(日期 → 类型 → 账户 → 交易方 → 金额 → 归属人)
            const key = buildDuplicateKey(r, matchFields)
            if (!groups.has(key)) groups.set(key, [])
            groups.get(key)!.push(r)
        }

        let grouped = Array.from(groups.entries()).filter(([, recs]) => recs.length > 1)

        // 备注相似度:启用后组内与首条(保留记录)差异过大的记录不再算同组。
        // 数据范围已被 matchFields 分组限定,这里只做组内过滤,不做跨组两两比较。
        const minSimilarity = Math.min(Math.max(minRemarkSimilarity ?? 0, 0), 1)
        if (minSimilarity > 0) {
            grouped = grouped
                .map(([key, recs]) => {
                    const [first, ...rest] = recs
                    const kept = rest.filter(r => textSimilarity(r.remark, first.remark) >= minSimilarity)
                    return [key, [first, ...kept]] as [string, typeof recs]
                })
                .filter(([, recs]) => recs.length > 1)
        }

        const duplicateGroups = grouped
            .map(([key, recs]) => ({
                key,
                count: recs.length,
                records: recs.map(formatRecord),
            }))
            .sort((a, b) => b.count - a.count)

        const totalDuplicates = duplicateGroups.reduce((sum, g) => sum + g.count - 1, 0)

        return {groups: duplicateGroups, totalDuplicates}
    })

    // 合并重复记录(字段级收敛,一次可提交多组)
    //
    // 服务端**不信任客户端的组划分**:用同一份 matchFields 重算分组 key,要求组内完全一致;
    // 再用 core 的 planDuplicateMerge 算真正要写回保留记录的字段(choices 必须是组内真实出现过的值)。
    // 附件只改关联(recordId → 保留记录),文件不删不复制 —— 合并的全部意义就是别丢信息。
    app.post('/merge-duplicates', {
        schema: {
            description: '合并重复记录:字段收敛到保留记录(组内最早一条),删除其余;支持一次提交多组',
            tags: ['记录'],
            body: zSchema(z.object({
                bookId: z.string().min(1),
                matchFields: dedupMatchFieldsSchema,
                groups: z.array(z.object({
                    keepId: z.string().min(1),
                    mergeIds: z.array(z.string().min(1)).min(1),
                    choices: mergeChoicesSchema.optional(),
                })).min(1).max(MAX_MERGE_GROUPS),
            })),
        },
    }, async (req, reply) => {
        const {bookId, matchFields, groups} = req.body as {
            bookId: string
            matchFields: DedupMatchFields
            groups: {
                keepId: string
                mergeIds: string[]
                choices?: {
                    accountId?: string | null
                    categoryCode?: string | null
                    remarkFrom?: string
                    remarkText?: string
                    payerText?: string
                }
            }[]
        }
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        // 组内 / 组间 id 交叉检查:一条记录只能被合并一次,保留记录不能同时是待删除记录
        const seen = new Set<string>()
        for (const g of groups) {
            if (g.mergeIds.includes(g.keepId)) {
                return reply.status(400).send({message: '保留记录不能同时出现在待删除记录里'})
            }
            for (const id of [g.keepId, ...g.mergeIds]) {
                if (seen.has(id)) return reply.status(400).send({message: `记录 ${id} 出现在多个重复组里`})
                seen.add(id)
            }
        }

        const records = await prisma.record.findMany({
            where: {id: {in: [...seen]}, accountBookId: bookId},
            include: RECORD_INCLUDE,
        })
        if (records.length !== seen.size) {
            return reply.status(400).send({message: '部分记录不存在,或不属于该账本'})
        }
        const byId = new Map(records.map(r => [r.id, r]))

        const merged: {
            keepId: string
            mergeIds: string[]
            patch: DuplicateMergePatch
            attachmentSourceIds: string[]
        }[] = []

        for (const g of groups) {
            // 顺序即语义:keepId 是保留记录,mergeIds 按传入顺序参与备注拼接
            const ordered = [byId.get(g.keepId)!, ...g.mergeIds.map(id => byId.get(id)!)]
            const mergeRecords = ordered.map(toMergeRecord)

            // 用同一份 matchFields 重算分组 key:客户端就算塞了不相干的记录也过不了
            const key = buildDuplicateKey(ordered[0], matchFields)
            const drifted = ordered.find(r => buildDuplicateKey(r, matchFields) !== key)
            if (drifted) {
                return reply.status(400).send({message: `记录 ${drifted.id} 与保留记录不是同一重复组(分组字段不一致)`})
            }

            // choices 校验:非空值必须是组内出现过的值(core 会静默回退,这里显式拒绝,避免「以为改了其实没改」)
            const chosen = g.choices
            if (chosen?.accountId != null && !mergeRecords.some(r => r.accountId === chosen.accountId)) {
                return reply.status(400).send({message: '所选账户不在该重复组内'})
            }
            if (chosen?.categoryCode != null && !mergeRecords.some(r => r.categoryCode === chosen.categoryCode)) {
                return reply.status(400).send({message: '所选分类不在该重复组内'})
            }
            if (chosen?.remarkFrom && !mergeRecords.some(r => r.id === chosen.remarkFrom)) {
                return reply.status(400).send({message: '指定的备注来源记录不在该重复组内'})
            }

            const plan = planDuplicateMerge(mergeRecords, chosen)
            if (plan.blocked) return reply.status(400).send({message: plan.blocked})
            merged.push({
                keepId: plan.keepId,
                mergeIds: plan.mergeIds,
                patch: plan.patch,
                attachmentSourceIds: plan.attachmentSourceIds,
            })
        }

        // 一个事务写完:迁移附件 → 更新保留记录 → 删除其余。顺序不能反(附件要先落到保留记录上)
        const ops: any[] = []
        for (const m of merged) {
            if (m.attachmentSourceIds.length > 0) {
                // 多对多:把源记录上的附件连到保留记录(原记录随后删除,关联由 Prisma 级联清理)
                ops.push(prisma.record.update({
                    where: {id: m.keepId},
                    data: {recordAttachments: {connect: m.attachmentSourceIds.map((attId: string) => ({id: attId}))}},
                }))
            }
            const {tags, ...rest} = m.patch
            ops.push(prisma.record.update({
                where: {id: m.keepId},
                data: {...rest, ...(tags ? {tags: JSON.stringify(tags)} : {})},
            }))
            // 被合并流水软删除进回收站（事务内与保留记录的更新同批执行）
            ops.push(prisma.record.updateMany(softDeleteUpdate('record', {id: {in: m.mergeIds}})))
        }
        // 去重合并：整次合并共用一个批次号，操作日志按批次归组
        patchRequestContext({batchId: randomUUID()})
        await prisma.$transaction(ops)

        // 余额重算:被合并的记录离开了原账户,保留记录也可能换了账户
        const affectedAccounts = new Set<string>()
        for (const r of records) {
            affectedAccounts.add(r.accountId)
            if (r.fromAccountId) affectedAccounts.add(r.fromAccountId)
            if (r.toAccountId) affectedAccounts.add(r.toAccountId)
        }
        for (const m of merged) {
            if (m.patch.accountId) affectedAccounts.add(m.patch.accountId)
        }
        for (const accId of affectedAccounts) {
            await refreshAccountBalance(accId)
        }

        return {
            success: true,
            mergedGroups: merged.length,
            mergedRecords: merged.reduce((sum, m) => sum + m.mergeIds.length, 0),
            keepIds: merged.map(m => m.keepId),
        }
    })

    // 批量删除
    app.post('/batch-delete', {
        schema: {
            description: '批量删除记录',
            tags: ['记录'],
            body: zSchema(z.object({ids: z.array(z.string()).min(1)})),
        },
    }, async (req, reply) => {
        const {ids} = req.body as { ids: string[] }
        if (!ids?.length) return reply.status(400).send({message: '请选择要删除的记录'})

        const userId = (req as any).user.id as string

        const records = await prisma.record.findMany({
            where: {id: {in: ids}},
        })

        if (records.length === 0) return reply.status(404).send({message: '记录不存在'})

        const bookIds = new Set(records.map(r => r.accountBookId))
        for (const bookId of bookIds) {
            try {
                await assertIsMember(bookId, userId)
            } catch (e: any) {
                return reply.status(e.statusCode || 403).send({message: e.message})
            }
        }

        // 多对多:先记下这些流水挂的附件,删完后只清理不再被任何流水/聊天引用的
        const attachedIds = await attachmentIdsOfRecords(ids)

        // 批量删除：同一批次号归组操作日志
        patchRequestContext({batchId: randomUUID()})
        await softDeleteMany(prisma, 'record', {id: {in: ids}})

        await cleanupOrphanAttachments(attachedIds)

        const affectedAccounts = new Set<string>()
        for (const r of records) {
            affectedAccounts.add(r.accountId)
            if (r.fromAccountId) affectedAccounts.add(r.fromAccountId)
            if (r.toAccountId) affectedAccounts.add(r.toAccountId)
        }
        for (const accId of affectedAccounts) {
            await refreshAccountBalance(accId)
        }

        return {success: true, deleted: records.length}
    })

    // 平账预览:按金额+方向配对「购物支出 / 退款收入」,返回待确认的组
    app.post('/offset/preview', {
        schema: {
            description: '平账配对预览：返回金额相等的一收一支组合（1:1 优先，其次单侧拆 1:N）',
            tags: ['记录'],
            body: zSchema(z.object({
                bookId: z.string().min(1),
                /** 组内时间跨度上限(天);null/缺省 = 不限,默认 90 */
                windowDays: z.number().int().min(1).nullable().optional(),
                sameAccount: z.boolean().optional(),
                sameOwner: z.boolean().optional(),
                /** 备注相似度阈值(0~1);<=0 不启用 */
                minRemarkSimilarity: z.number().min(0).max(1).optional(),
                // 以下与列表筛选同口径
                type: z.string().optional(),
                accountId: z.string().optional(),
                toAccountId: z.string().optional(),
                categoryCode: z.string().optional(),
                dateFrom: z.string().optional(),
                dateTo: z.string().optional(),
                ownerId: z.string().optional(),
                payer: z.string().optional(),
                amountFrom: z.number().optional(),
                amountTo: z.number().optional(),
                remark: z.string().optional(),
                tags: z.string().optional(),
            })),
        },
    }, async (req, reply) => {
        const body = req.body as Record<string, unknown> & { bookId: string }
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(body.bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const {bookId, windowDays = 90, sameAccount, sameOwner, minRemarkSimilarity, ...filter} = body as any

        // 平账只对收支有意义:未指定类型时默认只看 INCOME/EXPENSE(转账不参与)
        const where = buildRecordWhere(bookId, {
            ...filter,
            type: filter.type || 'INCOME,EXPENSE',
        })

        const records = await prisma.record.findMany({
            where,
            include: RECORD_INCLUDE,
            orderBy: {date: 'asc'},
        })

        const {groups, truncated} = matchOffsetGroups(
            records.map(r => ({
                id: r.id,
                type: r.type,
                amount: r.amount,
                date: dateTimeKey(r.date),
                accountId: r.accountId,
                ownerId: r.ownerId,
                // 备注用于「同额巧合」时的优先排序(不参与过滤)
                remark: r.remark ?? r.payer ?? '',
            })),
            {windowDays, sameAccount, sameOwner, minRemarkSimilarity},
        )

        const byId = new Map(records.map(r => [r.id, formatRecord(r)]))
        return {
            /** 参与配对的流水数(已应用筛选与「排除已平账」) */
            scanned: records.length,
            truncated,
            groups: groups.map(g => ({
                key: g.key,
                amount: g.amount,
                spanDays: g.spanDays,
                income: g.income.map(r => byId.get(r.id)).filter(Boolean),
                expense: g.expense.map(r => byId.get(r.id)).filter(Boolean),
            })),
        }
    })

    // 手动平账:以一条记录为锚点,列出所有能配平的对侧组合
    app.post('/offset/anchor-groups', {
        schema: {
            description: '手动平账：给定一条记录，返回能和它配平的候选组（锚点 + 对侧 1~5 笔）',
            tags: ['记录'],
            body: zSchema(z.object({
                bookId: z.string().min(1),
                anchorId: z.string().min(1),
                /** 组内时间跨度上限(天);null = 不限,默认 90 */
                windowDays: z.number().int().min(1).nullable().optional(),
                sameAccount: z.boolean().optional(),
                sameOwner: z.boolean().optional(),
                minRemarkSimilarity: z.number().min(0).max(1).optional(),
            })),
        },
    }, async (req, reply) => {
        const {bookId, anchorId, windowDays = 90, sameAccount, sameOwner, minRemarkSimilarity} = req.body as {
            bookId: string
            anchorId: string
            windowDays?: number | null
            sameAccount?: boolean
            sameOwner?: boolean
            minRemarkSimilarity?: number
        }
        const userId = (req as any).user.id as string

        try {
            await assertIsMember(bookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const anchor = await prisma.record.findFirst({
            where: {id: anchorId, accountBookId: bookId},
            include: RECORD_INCLUDE,
        })
        if (!anchor) return reply.status(404).send({message: '锚点记录不存在'})
        if (anchor.type !== 'INCOME' && anchor.type !== 'EXPENSE') {
            return reply.status(400).send({message: '只有收入/支出可以平账'})
        }

        // 对侧候选:同账本、未平账、类型相反、金额不超过锚点、时间在跨度内
        const dayMs = 86_400_000
        const dateFilter = windowDays == null ? {} : {
            date: {
                gte: new Date(anchor.date.getTime() - windowDays * dayMs),
                lte: new Date(anchor.date.getTime() + windowDays * dayMs),
            },
        }
        const pool = await prisma.record.findMany({
            where: {
                accountBookId: bookId,
                offsetAt: null,
                type: anchor.type === 'INCOME' ? 'EXPENSE' : 'INCOME',
                amount: {lte: anchor.amount},
                ...dateFilter,
            },
            include: RECORD_INCLUDE,
            orderBy: {date: 'asc'},
            take: 1000,
        })

        const toRow = (r: typeof anchor) => ({
            id: r.id,
            type: r.type,
            amount: r.amount,
            date: dateTimeKey(r.date),
            accountId: r.accountId,
            ownerId: r.ownerId,
            remark: r.remark ?? r.payer ?? '',
        })

        const {groups, truncated} = matchGroupsForAnchor(toRow(anchor), pool.map(toRow), {
            windowDays,
            sameAccount,
            sameOwner,
            minRemarkSimilarity,
        })

        const byId = new Map([anchor, ...pool].map(r => [r.id, formatRecord(r)]))
        return {
            anchor: formatRecord(anchor),
            scanned: pool.length,
            truncated,
            groups: groups.map(g => ({
                key: g.key,
                amount: g.amount,
                spanDays: g.spanDays,
                income: g.income.map(r => byId.get(r.id)).filter(Boolean),
                expense: g.expense.map(r => byId.get(r.id)).filter(Boolean),
            })),
        }
    })

    // 平账 / 取消平账(批量)
    app.post('/offset', {
        schema: {
            description: '平账或取消平账：标记后该批记录不计入收支统计与账户余额（记录保留，可撤销）',
            tags: ['记录'],
            body: zSchema(z.object({ ids: z.array(z.string()).min(1), offset: z.boolean() })),
        },
    }, async (req, reply) => {
        const {ids, offset} = req.body as { ids: string[]; offset: boolean }
        const userId = (req as any).user.id as string

        const records = await prisma.record.findMany({
            where: {id: {in: ids}},
            select: {id: true, accountId: true, fromAccountId: true, toAccountId: true, accountBookId: true},
        })
        if (records.length === 0) return reply.status(404).send({message: '记录不存在'})

        for (const bookId of new Set(records.map(r => r.accountBookId))) {
            try {
                await assertIsMember(bookId, userId)
            } catch (e: any) {
                return reply.status(e.statusCode || 403).send({message: e.message})
            }
        }

        // 平账/取消平账：同一批次号归组操作日志
        patchRequestContext({batchId: randomUUID()})
        const result = await prisma.record.updateMany({
            where: {id: {in: ids}},
            data: {offsetAt: offset ? new Date() : null},
        })

        // 平账改变了统计口径(收支/转账都不再计入),涉及账户的余额缓存要重算
        const affected = new Set<string>()
        for (const r of records) {
            if (r.accountId) affected.add(r.accountId)
            if (r.fromAccountId) affected.add(r.fromAccountId)
            if (r.toAccountId) affected.add(r.toAccountId)
        }
        for (const accId of affected) await refreshAccountBalance(accId)

        return {updated: result.count, offset}
    })

    // 更新单条
    app.patch('/:id', {
        schema: {
            description: '更新单条记录',
            tags: ['记录'],
            body: zSchema(updateRecordSchema),
            params: zSchema(z.object({id: z.string()})),
        },
    }, async (req, reply) => {
        const {id} = req.params as { id: string }
        const parsed = updateRecordSchema.safeParse(req.body)
        if (!parsed.success) {
            return reply.status(400).send({message: parsed.error.issues[0].message})
        }
        const userId = (req as any).user.id as string

        const existing = await prisma.record.findUnique({where: {id}})
        if (!existing) return reply.status(404).send({message: '记录不存在'})

        try {
            await assertIsMember(existing.accountBookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const updateData: any = {...parsed.data}
        delete updateData.attachmentIds
        if (parsed.data.tags) updateData.tags = JSON.stringify(parsed.data.tags)
        if (parsed.data.date) updateData.date = parseDayStart(parsed.data.date)

        // 转账的 accountId 必须跟着 fromAccountId:只改转出账户而 accountId 不动,会重新产生脏数据
        const nextType = (updateData.type as string | undefined) ?? existing.type
        const nextFrom = (updateData.fromAccountId as string | undefined) ?? existing.fromAccountId
        if (nextType === 'TRANSFER' && nextFrom) updateData.accountId = nextFrom

        // 更新为转账时，校验账户属于当前账本
        if (updateData.type === 'TRANSFER' && updateData.fromAccountId && updateData.toAccountId) {
            const transferAccounts = await prisma.account.findMany({
                where: {id: {in: [updateData.fromAccountId, updateData.toAccountId]}},
                select: {id: true, accountBookId: true},
            })
            if (transferAccounts.length !== 2 || transferAccounts.some(a => a.accountBookId !== existing.accountBookId)) {
                return reply.status(400).send({message: '转账账户不存在或不属于当前账本'})
            }
        }

        if (parsed.data.attachmentIds !== undefined) {
            const keptIds = new Set(parsed.data.attachmentIds)
            const current = await prisma.record.findUnique({
                where: {id},
                select: {recordAttachments: {select: {id: true}}},
            })
            const removedIds = (current?.recordAttachments ?? []).map((a) => a.id).filter((attId) => !keptIds.has(attId))

            // set 只替换「当前流水」的关联,不影响同一附件挂在别的流水上的记录
            await prisma.record.update({
                where: {id},
                data: {recordAttachments: {set: parsed.data.attachmentIds.map((attId) => ({id: attId}))}},
            })

            // 真正删掉:只清理已经不再被任何流水/聊天引用的附件(连带文件)
            await cleanupOrphanAttachments(removedIds)
        }

        const record = await prisma.record.update({
            where: {id},
            data: updateData,
            include: RECORD_INCLUDE,
        })

        const affectedAccounts = [
            existing.accountId, existing.fromAccountId, existing.toAccountId,
            record.accountId, record.fromAccountId, record.toAccountId,
        ].filter(Boolean) as string[]
        for (const accId of [...new Set(affectedAccounts)]) {
            await refreshAccountBalance(accId)
        }

        return formatRecord(record)
    })

    // 删除
    app.delete('/:id', {
        schema: {
            description: '删除记录及附件',
            tags: ['记录'],
            params: zSchema(z.object({id: z.string()})),
        },
    }, async (req, reply) => {
        const {id} = req.params as { id: string }
        const userId = (req as any).user.id as string

        const existing = await prisma.record.findUnique({where: {id}})
        if (!existing) return reply.status(404).send({message: '记录不存在'})

        try {
            await assertIsMember(existing.accountBookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        // 多对多:先记下该流水挂的附件,删除流水后只清理「不再被任何流水/聊天引用」的那些
        const attachedIds = await attachmentIdsOfRecords([id])

        // 软删除进回收站（A6 误删恢复）
        await softDeleteMany(prisma, 'record', {id})

        await cleanupOrphanAttachments(attachedIds)

        const affectedAccounts = [existing.accountId, existing.fromAccountId, existing.toAccountId].filter(Boolean) as string[]
        for (const accId of [...new Set(affectedAccounts)]) {
            await refreshAccountBalance(accId)
        }

        return {success: true}
    })

    // 复制记录
    app.post('/:id/clone', {
        schema: {
            description: '克隆记录',
            tags: ['记录'],
            params: zSchema(z.object({id: z.string()})),
        },
    }, async (req, reply) => {
        const {id} = req.params as { id: string }
        const userId = (req as any).user.id as string

        const existing = await prisma.record.findUnique({where: {id}})
        if (!existing) return reply.status(404).send({message: '记录不存在'})

        try {
            await assertIsMember(existing.accountBookId, userId)
        } catch (e: any) {
            return reply.status(e.statusCode || 403).send({message: e.message})
        }

        const cloned = await prisma.record.create({
            data: {
                accountBookId: existing.accountBookId,
                // 归一化:复制来源若为历史脏数据,新记录也不应继承非法类型
                type: normalizeRecordType(existing.type),
                amount: existing.amount,
                date: existing.date,
                remark: existing.remark,
                tags: existing.tags,
                accountId: existing.accountId,
                fromAccountId: existing.fromAccountId,
                toAccountId: existing.toAccountId,
                categoryCode: existing.categoryCode,
                payer: existing.payer,
                ownerId: userId,
            },
            include: RECORD_INCLUDE,
        })

        const affectedAccounts = [existing.accountId, existing.fromAccountId, existing.toAccountId].filter(Boolean) as string[]
        for (const accId of [...new Set(affectedAccounts)]) {
            await refreshAccountBalance(accId)
        }

        return formatRecord(cloned)
    })

    // 附件上传
    app.post('/upload', {
        schema: {
            description: '上传附件',
            tags: ['记录'],
        },
    }, async (req, reply) => {
        const data = await req.file()
        if (!data) return reply.status(400).send({message: '未上传文件'})

        const ext = path.extname(data.filename)
        const filename = `${randomUUID()}${ext}`
        const uploadsDir = path.join(process.cwd(), 'uploads')
        if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, {recursive: true})
        const filePath = path.join(uploadsDir, filename)

        const buffer = await data.toBuffer()
        await fs.promises.writeFile(filePath, buffer)

        const url = `/api/uploads/${filename}`
        const attachment = await prisma.recordAttachment.create({
            data: {path: url, originalFilename: data.filename},
        })

        // RN 等非浏览器客户端不携带 Origin 头,回退用 Host 构造,避免生成 localhost 地址导致移动端无法加载
        const origin = (req.headers.origin || `${req.protocol}://${req.headers.host || 'localhost:3002'}`).replace(/\/$/, '')
        return {id: attachment.id, url, fullUrl: `${origin}${url}`, originalFilename: data.filename}
    })

    // 附件下载
    app.get('/download', {
        schema: {
            description: '下载附件',
            tags: ['记录'],
            querystring: zSchema(z.object({path: z.string(), name: z.string().optional()})),
        },
    }, async (req, reply) => {
        const {path: filePath, name} = req.query as { path: string; name?: string }
        if (!filePath) return reply.status(400).send({message: '缺少 path 参数'})

        const uploadsDir = path.join(process.cwd(), 'uploads')
        const safeFilename = path.basename(filePath)
        const absolutePath = path.join(uploadsDir, safeFilename)
        if (!fs.existsSync(absolutePath)) return reply.status(404).send({message: '文件不存在'})

        const storedPath = `/api/uploads/${safeFilename}`
        const attachment = await prisma.recordAttachment.findFirst({
            where: {path: storedPath},
        })

        const buffer = await fs.promises.readFile(absolutePath)
        const filename = attachment?.originalFilename || name || path.basename(filePath)
        reply.header('Content-Type', 'application/octet-stream')
        reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
        return reply.send(buffer)
    })
}
