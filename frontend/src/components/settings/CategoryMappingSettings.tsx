import { useState, useEffect, useCallback } from 'react';
import {
  AccordionContent, AccordionItem, AccordionTrigger, } from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, } from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, } from '@/components/ui/alert-dialog'
import { HoldConfirmButton } from '@/components/ui/hold-confirm-button'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell, } from '@/components/ui/table'
import { Spinner } from '@/components/ui/spinner'
import { importExportApi, type CategoryMapping } from '@/api/import-export'
import { MAPPING_SOURCE_DEFS, errorMessage } from '@homibook/core';


import { DictCombobox } from '@/components/DictCombobox'
import { Plus, Pencil, Trash2, Link2, ChevronDown, Wrench } from 'lucide-react'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { toast } from 'sonner'

// 导入分类映射管理（仅管理员可见）
export function CategoryMappingSettings() {
  const [mappingSource, setMappingSource] = useState('alipay')
  const [mappings, setMappings] = useState<CategoryMapping[]>([])
  const [mappingsLoading, setMappingsLoading] = useState(false)
  const [mappingAddOpen, setMappingAddOpen] = useState(false)
  const [mappingEditTarget, setMappingEditTarget] = useState<CategoryMapping | null>(null)
  const [mappingNewSourceCategory, setMappingNewSourceCategory] = useState('')
  const [mappingNewPayerContains, setMappingNewPayerContains] = useState('')
  const [mappingNewDescriptionContains, setMappingNewDescriptionContains] = useState('')
  const [mappingNewTargetCode, setMappingNewTargetCode] = useState('')
  const [mappingNewRecordType, setMappingNewRecordType] = useState('__all__')
  const [mappingSubmitting, setMappingSubmitting] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [mappingDeleteTarget, setMappingDeleteTarget] = useState<CategoryMapping | null>(null)
  // 规则体检(H 项):一键合并等价重复规则(归一化后同键 → 保留最早一条)
  const [mergingDup, setMergingDup] = useState(false)
  const handleMergeDuplicates = async () => {
    setMergingDup(true)
    try {
      const res = await importExportApi.getDuplicateMappings('category')
      const groups = res.groups ?? []
      if (groups.length === 0) {
        toast.info('没有发现等价重复规则')
        return
      }
      let merged = 0
      for (const g of groups) {
        const r = await importExportApi.mergeMappings({ kind: 'category', ids: g.ids, strategy: 'keep-first' })
        merged += r.merged
      }
      toast.success(`已合并 ${groups.length} 组，删除 ${merged} 条重复规则`)
      await loadMappings(mappingSource)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setMergingDup(false)
    }
  }

  // 规则体检:清理目标分类编码已不在字典中的规则(多为早期 AI 把源分类名当编码写进来)
  const [cleaningInvalid, setCleaningInvalid] = useState(false)
  const handleCleanupInvalid = async () => {
    setCleaningInvalid(true)
    try {
      const res = await importExportApi.cleanupInvalidCategoryMappings()
      toast.success(res.removed > 0 ? `已清理 ${res.removed} 条无效规则` : '没有需要清理的规则')
      await loadMappings(mappingSource)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setCleaningInvalid(false)
    }
  }

  // 无效规则数(目标分类不在字典中 / 源分类与目标分类同名):工具条上提示 + 一键清理
  const invalidCount = mappings.filter(m => m.invalidReason).length

  // 加载分类映射
  const loadMappings = useCallback(async (source: string) => {
    setMappingsLoading(true)
    try {
      const result = await importExportApi.getMappings(source)
      setMappings(result.mappings)
    } catch (e) {
      toast.error(errorMessage(e, '加载分类映射失败'))
    } finally {
      setMappingsLoading(false)
    }
  }, [])

  // 面板展开挂载时加载数据，数据源变化时重新加载
  useEffect(() => { loadMappings(mappingSource) }, [mappingSource, loadMappings])

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  // 新增/编辑映射
  const handleSaveMapping = async () => {
    const errors: Record<string, string> = {}
    if (!mappingNewSourceCategory.trim()) errors.sourceCategory = '请输入CSV分类名'
    if (!mappingNewTargetCode) errors.targetCode = '请选择目标系统分类'
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return }
    setFieldErrors({})
    setMappingSubmitting(true)
    try {
      if (mappingEditTarget) {
        // 编辑：先删旧，再存新
        await importExportApi.deleteMapping(mappingEditTarget.id)
      }
      await importExportApi.saveMappings([{
        source: mappingSource,
        sourceCategory: mappingNewSourceCategory.trim(),
        payerContains: mappingNewPayerContains.trim() || undefined,
        descriptionContains: mappingNewDescriptionContains.trim() || undefined,
        recordType: mappingNewRecordType === '__all__' ? undefined : mappingNewRecordType || undefined,
        targetCategoryCode: mappingNewTargetCode,
      }])
      toast.success(mappingEditTarget ? '分类映射已更新' : '分类映射已添加')
      setMappingAddOpen(false)
      setMappingEditTarget(null)
      setMappingNewSourceCategory('')
      setMappingNewPayerContains('')
      setMappingNewDescriptionContains('')
      setMappingNewRecordType('__all__')
      setMappingNewTargetCode('')
      setFieldErrors({})
      await loadMappings(mappingSource)
    } catch (e) {
      toast.error(errorMessage(e, '保存分类映射失败'))
    } finally {
      setMappingSubmitting(false)
    }
  }

  // 删除映射
  const handleDeleteMapping = async () => {
    if (!mappingDeleteTarget) return
    try {
      await importExportApi.deleteMapping(mappingDeleteTarget.id)
      toast.success('分类映射已删除')
      setMappingDeleteTarget(null)
      await loadMappings(mappingSource)
    } catch (e) {
      toast.error(errorMessage(e, '删除分类映射失败'))
    }
  }

  return (
    <>
      <AccordionItem value="import-mappings" className="border rounded-xl px-5">
        <AccordionTrigger className="text-base font-semibold hover:no-underline">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
              <Link2 size={16} className="text-primary-foreground" />
            </div>
            导入分类映射
          </div>
        </AccordionTrigger>
        <AccordionContent className="pt-2 pb-5">
          <p className="text-sm text-muted-foreground mb-4">
            将 CSV 文件中的交易分类映射到系统中的分类编码，导入时自动匹配。匹配数据时匹配项目多的规则优先级高
          </p>

          {/* 工具条:左侧数据源,右侧「规则体检(下拉)」+ 主操作 —— 原先 4 个元素 justify-between
              被均匀拉开,一排 outline 按钮很散 */}
          <div className="flex items-center gap-2 mb-3">
            <Tabs value={mappingSource} onValueChange={setMappingSource}>
              <TabsList className="flex h-8 items-center gap-0.5 rounded-lg bg-muted p-0.5">
                {MAPPING_SOURCE_DEFS.map((s) => (
                  <TabsTrigger key={s.key} value={s.key} className="h-7 rounded-md px-3 text-xs">
                    {s.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {invalidCount > 0 && <span className="text-xs text-[#ef4444]">{invalidCount} 条无效</span>}
            <div className="flex items-center gap-1.5 ml-auto">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" className="h-8 text-xs">
                    <Wrench size={13} className="mr-1" />
                    规则体检
                    <ChevronDown size={12} className="ml-1 opacity-50" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44 bg-card border-border">
                  <DropdownMenuItem className="text-xs" disabled={mergingDup} onSelect={handleMergeDuplicates}>
                    合并重复规则
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-xs text-[#ef4444] focus:text-[#ef4444]"
                    disabled={cleaningInvalid}
                    onSelect={handleCleanupInvalid}
                  >
                    清理无效规则
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                size="sm"
                onClick={() => { setMappingEditTarget(null); setMappingNewSourceCategory(''); setMappingNewPayerContains(''); setMappingNewDescriptionContains(''); setMappingNewRecordType('__all__'); setMappingNewTargetCode(''); setFieldErrors({}); setMappingAddOpen(true) }}
                className="bg-primary hover:bg-primary/90 text-primary-foreground h-8 text-xs"
              >
                <Plus size={14} /> 新增映射
              </Button>
            </div>
          </div>

          {mappingsLoading ? (
            <Spinner className="py-8" />
          ) : mappings.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center gap-2 border rounded-lg border-dashed">
              <Link2 size={28} className="opacity-25" />
              <p className="text-sm text-muted-foreground">暂无映射</p>
            </div>
          ) : (
            <div className="border rounded-lg overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableHead className="text-xs">CSV 原始分类</TableHead>
                    <TableHead className="text-xs">交易方正则</TableHead>
                    <TableHead className="text-xs">说明正则</TableHead>
                    <TableHead className="text-xs">类型</TableHead>
                    <TableHead className="text-xs">系统分类编码</TableHead>
                    <TableHead className="text-xs w-16 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mappings.map((m) => (
                    <TableRow key={m.id} className="hover:bg-accent/50">
                      <TableCell className="text-sm py-2.5">{m.sourceCategory}</TableCell>
                      <TableCell className="text-xs text-muted-foreground py-2.5">
                        {m.payerContains || '—'}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground py-2.5">
                        {m.descriptionContains || '—'}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground py-2.5">
                        {m.recordType === 'INCOME' ? '收入' : m.recordType === 'EXPENSE' ? '支出' : m.recordType === 'TRANSFER' ? '转账' : '通用'}
                      </TableCell>
                      <TableCell className={`text-xs font-mono py-2.5 ${m.invalidReason ? 'text-[#ef4444]' : 'text-muted-foreground'}`}>
                        {m.targetCategoryCode}
                        {m.invalidReason && <span className="ml-1.5 font-sans">（{m.invalidReason}）</span>}
                      </TableCell>
                      <TableCell className="text-right py-2.5">
                        <div className="flex items-center justify-end gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-primary"
                            onClick={() => {
                              setMappingEditTarget(m)
                              setMappingNewSourceCategory(m.sourceCategory)
                              setMappingNewPayerContains(m.payerContains || '')
                              setMappingNewDescriptionContains(m.descriptionContains || '')
                              setMappingNewRecordType(m.recordType || '__all__')
                              setMappingNewTargetCode(m.targetCategoryCode)
                              setFieldErrors({})
                              setMappingAddOpen(true)
                            }}
                          >
                            <Pencil size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-[#ef4444]"
                            onClick={() => setMappingDeleteTarget(m)}
                          >
                            <Trash2 size={13} />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </AccordionContent>
      </AccordionItem>

      {/* 新增分类映射弹窗 */}
      <Dialog open={mappingAddOpen} onOpenChange={(open) => { setMappingAddOpen(open); if (!open) { setMappingEditTarget(null); setFieldErrors({}) } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{mappingEditTarget ? '编辑分类映射' : '新增分类映射'}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">CSV 原始分类名</Label>
              <Input
                placeholder="例如：餐饮美食"
                value={mappingNewSourceCategory}
                onChange={(e) => { setMappingNewSourceCategory(e.target.value); clearFieldError('sourceCategory') }}
                className={`bg-background border-border${fieldErrors.sourceCategory ? ' border-destructive' : ''}`}
                autoFocus
              />
              {fieldErrors.sourceCategory && <p className="mt-1 text-xs text-destructive">{fieldErrors.sourceCategory}</p>}
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">交易方正则 (可选)</Label>
              <Input
                placeholder="例如：麦当劳|肯德基，留空则不限制"
                value={mappingNewPayerContains}
                onChange={(e) => setMappingNewPayerContains(e.target.value)}
                className="bg-background border-border"
              />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">商品说明正则 (可选)</Label>
              <Input
                placeholder="例如：早餐|午餐，留空则不限制"
                value={mappingNewDescriptionContains}
                onChange={(e) => setMappingNewDescriptionContains(e.target.value)}
                className="bg-background border-border"
              />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">记录类型 (可选)</Label>
              <Select value={mappingNewRecordType} onValueChange={setMappingNewRecordType}>
                <SelectTrigger className="bg-background border-border">
                  <SelectValue placeholder="不限类型..." />
                </SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="__all__" className="text-xs">通用（不限）</SelectItem>
                  <SelectItem value="INCOME" className="text-xs">收入</SelectItem>
                  <SelectItem value="EXPENSE" className="text-xs">支出</SelectItem>
                  <SelectItem value="TRANSFER" className="text-xs">转账</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">目标系统分类编码</Label>
              <DictCombobox
                groups={
                  mappingNewRecordType === '__all__'
                    ? ['transaction_category_income', 'transaction_category_expense', 'transaction_category_transfer']
                    : mappingNewRecordType === 'INCOME'
                      ? ['transaction_category_income']
                      : mappingNewRecordType === 'EXPENSE'
                        ? ['transaction_category_expense']
                        : ['transaction_category_transfer']
                }
                value={mappingNewTargetCode}
                onChange={(v) => { setMappingNewTargetCode(v); clearFieldError('targetCode') }}
                placeholder="选择系统分类..."
                valueKey="code"
                className={fieldErrors.targetCode ? 'border-destructive' : undefined}
              />
              {fieldErrors.targetCode && <p className="mt-1 text-xs text-destructive">{fieldErrors.targetCode}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMappingAddOpen(false)}>取消</Button>
            <Button
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
              onClick={handleSaveMapping}
              disabled={mappingSubmitting}
            >
              {mappingSubmitting ? '添加中...' : '添加'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除映射确认弹窗 */}
      <AlertDialog open={!!mappingDeleteTarget} onOpenChange={() => setMappingDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除分类映射</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除 <strong className="text-[#ef4444]">{mappingDeleteTarget?.sourceCategory}</strong> → {mappingDeleteTarget?.targetCategoryCode} 的映射吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <HoldConfirmButton onConfirm={handleDeleteMapping}>删除</HoldConfirmButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
