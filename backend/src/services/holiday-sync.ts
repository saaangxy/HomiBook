import { prisma } from '../app.js'

/** 从配置的节假日 API 同步当前年份前后各一年的节假日/调休数据（供手动路由与定时任务共用） */
export async function syncHolidays(): Promise<{ imported: number }> {
  const config = await prisma.systemConfig.findUnique({ where: { key: 'holidayApiUrl' } })
  const apiUrl = config
    ? JSON.parse(config.value)
    : 'https://timor.tech/api/holiday/year/{year}'

  let imported = 0
  const currentYear = new Date().getFullYear()
  const years = [currentYear - 1, currentYear, currentYear + 1]

  for (const y of years) {
    const url = apiUrl.replace('{year}', String(y))
    const response = await fetch(url)
    if (!response.ok) continue

    const data = await response.json() as any

    // 解析 timor.tech API 格式: { code: 0, holiday: { "01-01": { holiday: true, name: "元旦", ... } } }
    // 也兼容其他 API 格式
    let holidays: Array<{ date: string; name: string; isWorkday: boolean }> = []

    if (data.holiday && typeof data.holiday === 'object') {
      // timor.tech 格式
      for (const [dateKey, info] of Object.entries(data.holiday) as [string, any][]) {
        if (info && typeof info === 'object') {
          holidays.push({
            date: `${y}-${dateKey}`,
            name: info.name || '',
            isWorkday: !info.holiday, // holiday=false 表示调休工作日
          })
        }
      }
    } else if (Array.isArray(data)) {
      // 数组格式: [{ date: "2026-01-01", name: "元旦", isOffDay: true }]
      holidays = data.map((item: any) => ({
        date: item.date,
        name: item.name || item.holidayName || '',
        isWorkday: item.isWorkday ?? !(item.isOffDay ?? item.holiday ?? true),
      }))
    } else if (Array.isArray(data.data)) {
      // 嵌套格式: { data: [...] }
      holidays = data.data.map((item: any) => ({
        date: item.date,
        name: item.name || item.holidayName || '',
        isWorkday: item.isWorkday ?? !(item.isOffDay ?? item.holiday ?? true),
      }))
    }

    // 批量 upsert
    for (const h of holidays) {
      await prisma.holiday.upsert({
        where: { date: new Date(h.date) },
        create: { date: new Date(h.date), name: h.name, isWorkday: h.isWorkday },
        update: { name: h.name, isWorkday: h.isWorkday },
      })
      imported++
    }
  }

  return { imported }
}
