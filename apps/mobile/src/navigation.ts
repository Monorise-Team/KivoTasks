import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

/** Ekrany na stosie: zakładki, a nad nimi szukanie, nowe zadanie i otwarte zadania. */
export type RootStackParams = {
  Tabs: undefined;
  NewIssue: undefined;
  Search: undefined;
  Issue: { identifier: string; uploadWarning?: string };
};

export type RootNavigation = NativeStackNavigationProp<RootStackParams>;
