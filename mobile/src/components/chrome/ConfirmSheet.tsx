import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { AlertTriangle, Check, Trash2 } from 'lucide-react-native';
import { useTheme, alpha, haptics } from '@/theme';
import { Text } from '@/components/ui/Text';
import { FormSheet } from './FormSheet';

/** 长按确认时长（毫秒），与 Web 端 HoldConfirmButton 一致 */
const HOLD_CONFIRM_MS = 1100;

/**
 * 长按确认按钮（与 Web 端 HoldConfirmButton 同款设计）：
 * 按住时从左向右填充进度，松手回退取消；填满后执行确认。
 */
function HoldConfirmButton({ label, onConfirm }: { label: string; onConfirm: () => void }) {
  const { colors } = useTheme();
  const fill = useSharedValue(0);
  const trackWidth = useSharedValue(0);
  const holdingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [done, setDone] = useState(false);
  const fillAnim = useAnimatedStyle(() => ({ width: trackWidth.value * fill.value }));

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const release = () => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    fill.value = withTiming(0, { duration: 180 });
  };

  const start = () => {
    if (done || holdingRef.current) return;
    holdingRef.current = true;
    fill.value = withTiming(1, { duration: HOLD_CONFIRM_MS, easing: Easing.inOut(Easing.quad) });
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      holdingRef.current = false;
      setDone(true);
      haptics.success();
      onConfirm();
    }, HOLD_CONFIRM_MS);
  };

  return (
    <Pressable
      onPressIn={start}
      onPressOut={release}
      accessibilityRole="button"
      accessibilityLabel={`按住${label}`}
      onLayout={(e) => { trackWidth.value = e.nativeEvent.layout.width; }}
      style={{ flex: 1, height: 46, borderRadius: 12, backgroundColor: colors.expense, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
    >
      <Animated.View
        pointerEvents="none"
        style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.28)' }, fillAnim]}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        {done ? (
          <Check size={16} color="#fff" strokeWidth={3} />
        ) : (
          <>
            <Trash2 size={14} color="#fff" />
            <Text style={{ fontSize: 14, fontWeight: '600', color: '#fff' }}>按住{label}</Text>
          </>
        )}
      </View>
    </Pressable>
  );
}

/** 自定义确认弹窗(替代系统 Alert):删除等危险操作二次确认共用 */
export function ConfirmSheet({ visible, title, message, confirmLabel = '删除', holdToConfirm = false, onConfirm, onClose }: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  /** 危险操作为 true 时使用长按确认按钮（与 Web 端长按删除设计一致） */
  holdToConfirm?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  return (
    <FormSheet visible={visible} title={title} onClose={onClose}>
      <View style={{ alignItems: 'center', paddingVertical: 6 }}>
        <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: alpha(colors.expense, 0.12), alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
          <AlertTriangle size={26} color={colors.expense} />
        </View>
        {message ? (
          <Text style={{ fontSize: 14, color: colors.mutedForeground, textAlign: 'center', lineHeight: 20 }}>{message}</Text>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 20, alignSelf: 'stretch' }}>
          <Pressable
            onPress={onClose}
            style={{ flex: 1, height: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ fontSize: 14, fontWeight: '500' }}>取消</Text>
          </Pressable>
          {holdToConfirm ? (
            <HoldConfirmButton label={confirmLabel} onConfirm={onConfirm} />
          ) : (
            <Pressable
              onPress={onConfirm}
              style={{ flex: 1, height: 46, borderRadius: 12, backgroundColor: colors.expense, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ fontSize: 14, fontWeight: '600', color: '#fff' }}>{confirmLabel}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </FormSheet>
  );
}

// ── 页面级 Confirm Provider:在作用域内挂载唯一一个 ConfirmSheet ──
// 避免 ConfirmSheet 渲染在长列表组件内部时,FormSheet 的 absoluteFill 填充的是
// 组件根 View(被内容撑到几千 px),底部 sheet 落在屏幕外用户需滚动很远才能看到。
// 用法:页面顶层包 <ConfirmProvider>,子组件用 useConfirm() 触发。
export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  /** 危险操作改为长按确认（与 Web 端长按删除设计一致） */
  holdToConfirm?: boolean;
  onConfirm: () => void | Promise<void>;
}

interface ConfirmContextValue {
  confirm: (opts: ConfirmOptions) => void;
}

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

/** 调用 confirm({title, message, onConfirm}) 触发二次确认弹窗,必须在 ConfirmProvider 内使用 */
export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm 必须在 ConfirmProvider 内使用');
  return ctx.confirm;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);

  const close = useCallback(() => setOpts(null), []);
  const handleConfirm = useCallback(() => {
    const o = opts;
    setOpts(null);
    o?.onConfirm();
  }, [opts]);

  return (
    <ConfirmContext.Provider value={{ confirm: setOpts }}>
      {children}
      <ConfirmSheet
        visible={!!opts}
        title={opts?.title ?? ''}
        message={opts?.message}
        confirmLabel={opts?.confirmLabel}
        holdToConfirm={opts?.holdToConfirm}
        onConfirm={handleConfirm}
        onClose={close}
      />
    </ConfirmContext.Provider>
  );
}
