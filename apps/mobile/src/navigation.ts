import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

/** Ekrany na stosie: zakładki, a nad nimi otwarte zadania (podzadanie otwiera się nad zadaniem). */
export type RootStackParams = {
  Tabs: undefined;
  Issue: { identifier: string };
};

export type RootNavigation = NativeStackNavigationProp<RootStackParams>;
