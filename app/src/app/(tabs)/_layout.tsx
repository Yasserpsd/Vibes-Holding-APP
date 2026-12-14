import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import { useState, type ComponentProps } from 'react';
import { Platform } from 'react-native';

import { useAuth } from '@/auth/AuthProvider';
import { AdvisorDockButton, useAskAdvisor, useCurrentAdvisorContext } from '@/components/advisor/AskAdvisor';
import { TabBarBackdrop, TabBarGlyph, TabBarItem, TabBarLabel, tabBarSheetStyle, tabIconColor } from '@/components/GlobalTabBar';
import { t, type StringKey } from '@/i18n';
import { useTabBadges } from '@/lib/badges';
import { useHiddenTabs } from '@/lib/personaTabs';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, shadows, typography } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type TabDefinition = {
  name: string;
  title: StringKey;
  icon: IoniconName;
  iconOutline: IoniconName;
};

// Order matters: the first tab sits where reading starts (the right in Arabic, the left in English).
const TABS: TabDefinition[] = [
  { name: 'index', title: 'tabs.home', icon: 'home', iconOutline: 'home-outline' },
  { name: 'projects', title: 'tabs.projects', icon: 'briefcase', iconOutline: 'briefcase-outline' },
  { name: 'advisor', title: 'tabs.advisor', icon: 'sparkles', iconOutline: 'sparkles-outline' },
  // M75 (owner): the news tab became the fixed «الإشعارات» center for every persona.
  // M232 (owner): it is the member's «بريد وارد» / Inbox — an envelope, with the management's messages first.
  { name: 'news', title: 'tabs.inbox', icon: 'mail', iconOutline: 'mail-outline' },
  { name: 'account', title: 'tabs.account', icon: 'person', iconOutline: 'person-outline' },
];

// M363: the bar's parts (the glass sheet, the item with its golden capsule and beam, the icon, the label) are the
// SAME components the twin bar draws on every other screen — see components/GlobalTabBar.tsx. Nothing about the
// bar's look is decided in this file.

export default function TabsLayout() {
  // M75: «+N» on the tabs — fresh things since this device last looked.
  const badges = useTabBadges();
  // The advisor dock opens the conversation knowing what the member was looking at (the old FAB's brain).
  const ask = useAskAdvisor();
  const advisorContext = useCurrentAdvisorContext();
  // M99: the persona decides the bar — a hidden tab leaves it (its screen stays reachable by path).
  const hiddenTabs = useHiddenTabs();
  // 2026-11-25 (Android «addViewAt… The specified child already has a parent»): a sign-out or a sign-in REBUILDS the
  // tabs instead of re-sorting them. The persona orders the home blocks, the service grid, the meetups strip and
  // this bar, so the account change moved views that were already on screen; when the session was refused while
  // the app was paused (in the background, or under the system's notification prompt) the move was mounted together
  // with the removal of this screen for the gate, and Android refused it — a crash on the way back to the app. New
  // views are never moved. The number changes in the same render as the status (no commit in between), and never
  // for the first answer of a launch («loading» → …), so an ordinary start draws once.
  const { status } = useAuth();
  const [seenStatus, setSeenStatus] = useState(status);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  if (seenStatus !== status) {
    setSeenStatus(status);
    if (seenStatus !== 'loading' && status !== 'loading') setSessionEpoch((epoch) => epoch + 1);
  }
  const badgeOf = (name: string): number =>
    name === 'news' ? badges.inbox : name === 'projects' ? badges.projects : name === 'index' ? badges.home : name === 'account' ? badges.account : 0;
  return (
    <Tabs
      key={sessionEpoch}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.black },
        tabBarActiveTintColor: colors.gold,
        tabBarInactiveTintColor: colors.textMuted,
        // M363: the glass sheet with its lit golden edge — the shared sheet style, and the sheen and filament on it.
        tabBarStyle: tabBarSheetStyle(),
        tabBarBackground: () => <TabBarBackdrop />,
        tabBarLabelStyle: typography.tabLabel,
        // The labels and the count badge keep their size whatever the system font size is (see TabBarLabel).
        tabBarAllowFontScaling: false,
        // Android resizes the window for the keyboard, so the bar would ride above it and eat the
        // composer's room (advisor chat, searches); it steps aside while typing. iOS keeps its bar.
        tabBarHideOnKeyboard: Platform.OS === 'android',
      }}
    >
      {TABS.map((tab) =>
        tab.name === 'advisor' ? (
          // Owner (2026-10-18): the advisor is THE raised golden circle in the middle of the bar — no label.
          <Tabs.Screen
            key={tab.name}
            name={tab.name}
            options={{
              title: t(tab.title),
              tabBarIcon: ({ focused }) => <AdvisorDockButton focused={focused} />,
              tabBarLabel: () => null,
              // No visible label, so the screen reader needs one of its own.
              tabBarAccessibilityLabel: t(tab.title),
            }}
            listeners={{
              tabPress: (event) => {
                // With a registered screen context, the dock opens the advisor already briefed on it.
                if (!advisorContext) return;
                event.preventDefault();
                ask(advisorContext);
              },
            }}
          />
        ) : (
          <Tabs.Screen
            key={tab.name}
            name={tab.name}
            options={{
              title: t(tab.title),
              // A tab the persona hides (M99) draws nothing but KEEPS its slot, so the advisor circle stays in
              // the middle of the bar — two slots on each side (emulator review, item 17). `href: null` removed
              // the slot and pushed the circle off-centre. The screen itself stays reachable by its path.
              // M363: every other tab is the shared item. The navigator hands it the REAL focus (`aria-selected`):
              // it draws each icon twice, a lit copy and a quiet one, and only swaps their opacity, so an icon
              // alone never learns that its tab was chosen — the item does, and moves the capsule, the beam and
              // the icon from it.
              tabBarButton: hiddenTabs.has(tab.name)
                ? () => null
                : (props) => (
                    <TabBarItem
                      selected={props['aria-selected'] === true}
                      onPress={(event) => props.onPress?.(event)}
                      onLongPress={(event) => props.onLongPress?.(event)}
                      accessibilityLabel={props['aria-label']}
                      testID={props.testID}
                    >
                      {props.children}
                    </TabBarItem>
                  ),
              tabBarIcon: ({ focused }) =>
                // M242: «بريد وارد» with an unread management message — the «unread» envelope, gold over its glow
                // while the tab is not the chosen one (on the capsule the envelope wears the gold's ink).
                tab.name === 'news' && badges.inbox > 0 ? (
                  <TabBarGlyph name={focused ? 'mail-unread' : 'mail-unread-outline'} color={tabIconColor(focused)} unread={!focused} />
                ) : (
                  <TabBarGlyph name={focused ? tab.icon : tab.iconOutline} color={tabIconColor(focused)} />
                ),
              tabBarLabel: ({ focused }) => <TabBarLabel title={t(tab.title)} selected={focused} />,
              // The label is drawn by TabBarLabel, so the screen reader's words are set here.
              tabBarAccessibilityLabel: tab.name === 'news' && badges.inbox > 0 ? t('inbox.tabUnread', { count: badges.inbox }) : t(tab.title),
              tabBarBadge: badgeOf(tab.name) > 0 ? (badgeOf(tab.name) > 9 ? '+9' : `+${badgeOf(tab.name)}`) : undefined,
              tabBarBadgeStyle: styles.badge,
            }}
          />
        ),
      )}
    </Tabs>
  );
}

const styles = themedStyles(() => ({
  // M75: the «+N» pill on a tab — small, golden, impossible to miss.
  badge: {
    backgroundColor: colors.gold,
    color: colors.goldInk,
    fontFamily: fonts.bold,
    fontSize: 10,
    lineHeight: 14,
    minWidth: 20,
    boxShadow: shadows.glowGoldFaint,
  },
}));
