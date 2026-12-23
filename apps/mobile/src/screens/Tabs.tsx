import { Screen, TabBar, useMobileTheme, type TabBarTab } from "@monorise-team/mobile/ui";
import InboxIcon from "lucide-react-native/icons/inbox";
import ListTodo from "lucide-react-native/icons/list-todo";
import SettingsIcon from "lucide-react-native/icons/settings";
import { useState, type ComponentType } from "react";
import { StyleSheet, View } from "react-native";
import { useAppState } from "../app-state";
import { useRefreshOnReturn } from "../use-paged-list";
import { Inbox } from "./Inbox";
import { MyIssues } from "./MyIssues";
import { Settings } from "./Settings";

type TabKey = "issues" | "inbox" | "settings";

const VIEWS: Record<TabKey, ComponentType<{ active: boolean }>> = {
  issues: MyIssues,
  inbox: Inbox,
  settings: Settings,
};

/** Trzy zakładki aplikacji. Raz otwarta zostaje w pamięci, żeby powrót nie gubił miejsca na liście. */
export function Tabs() {
  const { unread, refreshUnread } = useAppState();
  const { gap } = useMobileTheme();
  const [active, setActive] = useState<TabKey>("issues");
  const [opened, setOpened] = useState<readonly TabKey[]>(["issues"]);
  useRefreshOnReturn(true, refreshUnread);

  const tabs: readonly TabBarTab<TabKey>[] = [
    { key: "issues", label: "Zadania", icon: ListTodo },
    { key: "inbox", label: "Skrzynka", icon: InboxIcon, count: unread },
    { key: "settings", label: "Ustawienia", icon: SettingsIcon },
  ];
  return (
    <Screen>
      <View style={[styles.screen, { padding: gap, gap }]}>
        {opened.map((key) => {
          const TabView = VIEWS[key];
          return (
            <View key={key} style={[styles.screen, { gap }, key === active ? null : styles.hidden]}>
              <TabView active={key === active} />
            </View>
          );
        })}
        <TabBar
          tabs={tabs}
          active={active}
          onChange={(key) => {
            setActive(key);
            setOpened((current) => (current.includes(key) ? current : [...current, key]));
          }}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  hidden: { display: "none" },
});
