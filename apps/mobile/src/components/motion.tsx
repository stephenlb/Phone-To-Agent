/** Small movements that answer a touch or show progress. They stay still if the user prefers less motion. */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, type PressableProps, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';

const useNativeDriver = Platform.OS !== 'web'; // browsers have none

let isReduced = false;
AccessibilityInfo.isReduceMotionEnabled().then((value) => (isReduced = value)).catch(() => {});
AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => (isReduced = value));

/** A button that gives way a little under the finger. */
export function Springy({ style, children, ...props }: Omit<PressableProps, 'style' | 'children'> & { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const [scale] = useState(() => new Animated.Value(1));
  const to = (toValue: number) => {
    if (!isReduced || toValue === 1) Animated.spring(scale, { toValue, useNativeDriver, speed: 40, bounciness: toValue === 1 ? 10 : 0 }).start();
  };
  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Pressable accessibilityRole="button" {...props} onPressIn={() => to(0.96)} onPressOut={() => to(1)} style={style}>
        {children}
      </Pressable>
    </Animated.View>
  );
}

/** Lets new content rise into place. */
export function Appear({ animate = true, children }: { animate?: boolean; children: ReactNode }) {
  const [progress] = useState(() => new Animated.Value(animate && !isReduced ? 0 : 1));
  useEffect(() => {
    Animated.timing(progress, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver }).start();
  }, [progress]);
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [12, 0] });
  return <Animated.View style={{ opacity: progress, transform: [{ translateY }] }}>{children}</Animated.View>;
}

/** Three dots that take turns, while an agent works. */
export function Dots({ color }: { color: string }) {
  const [time] = useState(() => new Animated.Value(0));
  const loop = useRef<Animated.CompositeAnimation>(undefined);
  useEffect(() => {
    if (isReduced) return;
    loop.current = Animated.loop(Animated.timing(time, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver }));
    loop.current.start();
    return () => loop.current?.stop();
  }, [time]);
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Working" style={styles.dots}>
      {[0.15, 0.35, 0.55].map((peak) => {
        const opacity = time.interpolate({ inputRange: [0, peak, peak + 0.3, 1], outputRange: [0.3, 1, 0.3, 0.3] });
        return <Animated.View key={peak} style={[styles.dot, { backgroundColor: color, opacity }]} />;
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  dots: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 20 },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
