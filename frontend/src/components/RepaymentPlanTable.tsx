import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import dayjs from 'dayjs'
import type { RepaymentPlan } from '@/api/recurring'
import { formatMoney } from '@homibook/core'

interface Props {
  plans: RepaymentPlan[]
}

export function RepaymentPlanTable({ plans }: Props) {
  if (plans.length === 0) {
    return <p className="text-sm text-muted-foreground text-center py-4">暂无还款计划</p>
  }

  // 待还利息 = 总利息 − 截至本期的利息累计(最后一期归零)。贷款预览与已生成计划共用同一算法。
  // 用前缀和数组而不是渲染期累加变量:在渲染中改值会触发 react-hooks/immutability
  const totalInterest = plans.reduce((s, p) => s + p.interest, 0)
  const cumInterest = plans.reduce<number[]>((acc, p, i) => [...acc, (acc[i - 1] ?? 0) + p.interest], [])
  const rows = plans.map((p, i) => ({ ...p, interestLeft: Math.max(0, totalInterest - cumInterest[i]) }))

  return (
    <div className="max-h-[400px] overflow-y-auto border border-border rounded-lg">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="text-xs w-12">期数</TableHead>
            <TableHead className="text-xs">日期</TableHead>
            <TableHead className="text-xs text-right">月还款额</TableHead>
            <TableHead className="text-xs text-right">本金</TableHead>
            <TableHead className="text-xs text-right">利息</TableHead>
            <TableHead className="text-xs text-right">待还利息</TableHead>
            <TableHead className="text-xs text-right">剩余本金</TableHead>
            <TableHead className="text-xs w-20">状态</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((p) => (
            <TableRow key={p.id || p.period}>
              <TableCell className="text-xs py-1.5">{p.period}</TableCell>
              <TableCell className="text-xs py-1.5">
                {dayjs(p.dueDate).format('YYYY-MM-DD')}
              </TableCell>
              <TableCell className="text-xs py-1.5 text-right">{formatMoney(p.totalPayment)}</TableCell>
              <TableCell className="text-xs py-1.5 text-right">{formatMoney(p.principal)}</TableCell>
              <TableCell className="text-xs py-1.5 text-right">{formatMoney(p.interest)}</TableCell>
              <TableCell className="text-xs py-1.5 text-right">{formatMoney(p.interestLeft)}</TableCell>
              <TableCell className="text-xs py-1.5 text-right">{formatMoney(p.remainingPrincipal)}</TableCell>
              <TableCell className="py-1.5 whitespace-nowrap">
                {(() => {
                  const isPastDue = !dayjs(p.dueDate).isAfter(dayjs())
                  if (p.status === 'GENERATED') {
                    return <Badge className="text-[10px] bg-[#22c55e]/10 text-[#22c55e] whitespace-nowrap">已生成</Badge>
                  }
                  if (p.status === 'FAILED') {
                    return <Badge variant="destructive" className="text-[10px] whitespace-nowrap">生成失败</Badge>
                  }
                  if (isPastDue) {
                    return <Badge className="text-[10px] whitespace-nowrap">已到期</Badge>
                  }
                  return <Badge variant="secondary" className="text-[10px] whitespace-nowrap">待还款</Badge>
                })()}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
