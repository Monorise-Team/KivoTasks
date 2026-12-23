import type { IssueComment } from "@kivotasks/client";
import { COMMENT_DELETED_LABEL, formatDateTime, UNKNOWN_PERSON_LABEL } from "@kivotasks/client/display";
import { AppText, Avatar, Badge } from "@monorise-team/mobile/ui";
import { StyleSheet, View } from "react-native";
import { Markdown } from "./Markdown";

/** Komentarz do czytania; edycja, usuwanie i dodawanie reakcji zostają w przeglądarce (ADR-0124). */
export function CommentItem({ comment }: { comment: IssueComment }) {
  const author = comment.authorName ?? UNKNOWN_PERSON_LABEL;
  if (comment.deleted) {
    return (
      <View style={styles.comment}>
        <AppText variant="muted" style={styles.deleted}>
          {COMMENT_DELETED_LABEL}
        </AppText>
      </View>
    );
  }
  return (
    <View style={styles.comment}>
      <View style={styles.header}>
        <Avatar name={author} seed={comment.authorAccountId} size={28} />
        <View style={styles.author}>
          <AppText style={styles.name}>{author}</AppText>
          <AppText variant="muted">
            {formatDateTime(comment.createdAt)}
            {comment.editedAt ? " · edytowano" : ""}
          </AppText>
        </View>
      </View>
      <Markdown body={comment.body ?? ""} mentionedAccountIds={comment.mentionedAccountIds} />
      {comment.reactions.length > 0 ? (
        <View style={styles.reactions}>
          {comment.reactions.map(({ emoji, count, reactedByMe }) => (
            <Badge key={emoji} label={`${emoji} ${count}`} tone={reactedByMe ? "accent" : "neutral"} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  comment: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  header: { flexDirection: "row", alignItems: "center", gap: 10 },
  author: { flex: 1 },
  name: { fontWeight: "500" },
  deleted: { fontStyle: "italic" },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
