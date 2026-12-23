import { parseMarkdownBlocks, type MarkdownBlockNode, type MarkdownInlineNode } from "@kivotasks/client/display";
import { AppText, useMobileTheme, type MobileTheme } from "@monorise-team/mobile/ui";
import { useMemo, type ReactNode } from "react";
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { webUrl } from "../session";

const MONOSPACE = Platform.select({ ios: "Menlo", default: "monospace" });

const open = (address: string) => void Linking.openURL(address).catch(() => undefined);

function renderInline(nodes: readonly MarkdownInlineNode[], theme: MobileTheme): ReactNode[] {
  const { colors } = theme;
  const link = (key: number, address: string, label: string) => (
    <Text
      key={key}
      accessibilityRole="link"
      onPress={() => open(address)}
      style={[styles.link, { color: colors.accentText }]}
    >
      {label}
    </Text>
  );
  return nodes.map((node, key) => {
    switch (node.type) {
      case "text":
        return node.value;
      case "break":
        return "\n";
      case "strong":
        return (
          <Text key={key} style={styles.strong}>
            {renderInline(node.children, theme)}
          </Text>
        );
      case "em":
        return (
          <Text key={key} style={styles.italic}>
            {renderInline(node.children, theme)}
          </Text>
        );
      case "del":
        return (
          <Text key={key} style={[styles.deleted, { color: colors.textMuted }]}>
            {renderInline(node.children, theme)}
          </Text>
        );
      case "code":
        return (
          <Text key={key} style={[styles.inlineCode, { backgroundColor: colors.control }]}>
            {node.value}
          </Text>
        );
      case "link":
        // Załącznik ma adres względny i otwiera się w przeglądarce, po zalogowaniu
        return link(key, node.href.startsWith("/") ? webUrl(node.href) : node.href, node.label);
      case "image":
        return link(key, node.src.startsWith("/") ? webUrl(node.src) : node.src, `[obraz: ${node.alt || "bez nazwy"}]`);
      case "mention":
        return (
          <Text key={key} style={[styles.mention, { color: colors.accentText }]}>
            @{node.label}
          </Text>
        );
    }
  });
}

function renderBlock(block: MarkdownBlockNode, key: number, theme: MobileTheme): ReactNode {
  const { colors, radius } = theme;
  switch (block.type) {
    case "paragraph":
      return <AppText key={key}>{renderInline(block.children, theme)}</AppText>;
    case "heading":
      return (
        <AppText key={key} variant="heading" style={block.level > 1 ? styles.smallHeading : null}>
          {renderInline(block.children, theme)}
        </AppText>
      );
    case "blockquote":
      return (
        <View key={key} style={[styles.quote, { borderColor: colors.border }]}>
          <AppText variant="secondary" style={styles.italic}>
            {renderInline(block.children, theme)}
          </AppText>
        </View>
      );
    case "code":
      return (
        <ScrollView
          key={key}
          horizontal
          style={{ borderRadius: radius.control, backgroundColor: colors.control }}
          contentContainerStyle={styles.codeBlock}
        >
          <AppText variant="muted" style={[styles.code, { color: colors.text }]}>
            {block.value}
          </AppText>
        </ScrollView>
      );
    case "list":
      return (
        <View key={key} style={styles.list}>
          {block.items.map((item, index) => (
            <View key={index} style={styles.listItem}>
              <AppText variant="secondary" style={styles.marker}>
                {block.ordered ? `${index + 1}.` : "•"}
              </AppText>
              <AppText style={styles.grow}>{renderInline(item, theme)}</AppText>
            </View>
          ))}
        </View>
      );
  }
}

export interface MarkdownProps {
  body: string;
  /** Wzmianki potwierdzone przez serwer; bez listy wyróżniamy każdy poprawny zapis. */
  mentionedAccountIds?: readonly string[];
}

/**
 * Opis i komentarz z tym samym, ograniczonym Markdown co w przeglądarce. Obrazy i załączniki to linki otwierane w
 * przeglądarce, bo telefon nie pobiera plików (ADR-0124).
 */
export function Markdown({ body, mentionedAccountIds }: MarkdownProps) {
  const theme = useMobileTheme();
  const blocks = useMemo(
    () => parseMarkdownBlocks(body, mentionedAccountIds?.length ? new Set(mentionedAccountIds) : undefined),
    [body, mentionedAccountIds],
  );
  return <View style={styles.blocks}>{blocks.map((block, index) => renderBlock(block, index, theme))}</View>;
}

const styles = StyleSheet.create({
  blocks: { gap: 8 },
  strong: { fontWeight: "600" },
  italic: { fontStyle: "italic" },
  deleted: { textDecorationLine: "line-through" },
  link: { textDecorationLine: "underline" },
  mention: { fontWeight: "500" },
  inlineCode: { fontFamily: MONOSPACE, fontSize: 13 },
  smallHeading: { fontSize: 15, lineHeight: 21 },
  quote: { borderLeftWidth: 2, paddingLeft: 12 },
  codeBlock: { padding: 12 },
  code: { fontFamily: MONOSPACE },
  list: { gap: 4 },
  listItem: { flexDirection: "row", gap: 8 },
  marker: { minWidth: 16, textAlign: "right", lineHeight: 21 },
  grow: { flex: 1 },
});
