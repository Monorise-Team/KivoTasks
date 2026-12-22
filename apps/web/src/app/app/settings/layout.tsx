"use client";

import { SettingsLayout, type SettingsNavItem } from "@monorise-team/ui";
import { Mail, MessageSquare, Palette, Plug } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import {
  DEFAULT_SETTINGS_SECTION,
  parseAppRoute,
  settingsSectionPath,
  visibleSettingsSections,
  type SettingsSectionId,
} from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";

function sectionIcon(id: SettingsSectionId): ReactNode {
  switch (id) {
    case "appearance":
      return <Palette aria-hidden />;
    case "notifications":
      return <Mail aria-hidden />;
    case "slack":
      return <MessageSquare aria-hidden />;
    case "integrations":
      return <Plug aria-hidden />;
  }
}

export default function SettingsRouteLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { canManageIntegrations } = useKivoTasks();

  const route = useMemo(() => parseAppRoute(pathname), [pathname]);
  const activeSection: SettingsSectionId = route.kind === "settings" ? route.section : DEFAULT_SETTINGS_SECTION;

  const items = useMemo<SettingsNavItem[]>(() => {
    const sections = visibleSettingsSections(
      canManageIntegrations,
      activeSection === "integrations" ? "integrations" : undefined,
    );
    return sections.map((section) => ({
      id: section.id,
      label: section.label,
      icon: sectionIcon(section.id),
      description: section.description,
      href: section.path,
    }));
  }, [canManageIntegrations, activeSection]);

  return (
    <SettingsLayout
      surface="none"
      items={items}
      activeId={activeSection}
      onActiveChange={(id) => {
        router.push(settingsSectionPath(id as SettingsSectionId));
      }}
    >
      {children}
    </SettingsLayout>
  );
}
