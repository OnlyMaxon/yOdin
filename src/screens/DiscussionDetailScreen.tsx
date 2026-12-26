import React, { useEffect, useState, useRef, useMemo } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  Platform,
  ActivityIndicator,
  Alert,
  LayoutAnimation,
  UIManager,
  Animated,
} from 'react-native';
import TextInput from '../components/AppTextInput';
import Text from '../components/AppText';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  useAnimatedKeyboard,
  useAnimatedStyle,
  useAnimatedReaction,
  runOnJS,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/useAuthStore';
import { useFeedStore } from '../store/useFeedStore';
import {
  fetchDiscussionById,
  fetchReplies,
  addReply,
  saveDiscussion,
  unsaveDiscussion,
  voteReply,
  acceptReply,
} from '../services/discussionService';
import { createNotification, notifyMentions } from '../services/notificationService';
import { createReport } from '../services/reportService';
import { Reply, Discussion, ReportReason } from '../types';
import { getFlagEmoji } from '../utils/flagEmoji';
import { useCountryName } from '../utils/countryName';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../hooks/useTheme';
import { ColorPalette } from '../theme/colors';
import { Typography } from '../theme/typography';
import Avatar from '../components/Avatar';
import PhotoGrid from '../components/PhotoGrid';
import VideoPlayerView from '../components/VideoPlayerView';
import ReportSheet from '../components/ReportSheet';
import { isDeletedAuthor } from '../utils/author';
import { useWithoutBlocked } from '../hooks/useWithoutBlocked';
import { shareUrl } from '../services/share';
import { shareDiscussionUrl } from '../config/links';

// Enable the collapse/expand animation for the question attachment on old-arch Android.
if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const SWIPE_MAX = 90;
const SWIPE_THRESHOLD = 52;

// Telegram-style swipe-to-reply: drag a message right past a threshold to reply.
// A reply arrow fades in as you drag; the row springs back on release. Built on
// gesture-handler Pan (runOnJS so it drives a plain RN Animated.Value — no
// reanimated worklets/babel setup needed).
function SwipeToReply({
  children,
  onReply,
  enabled,
}: {
  children: React.ReactNode;
  onReply: () => void;
  enabled: boolean;
}) {
  const { colors } = useTheme();
  const tx = useRef(new Animated.Value(0)).current;
  const dragX = useRef(0);

  // Read through a ref so the gesture can be built once: without it the handler
  // closes over the first render's onReply forever. Same shape as useSheetDrag,
  // which already does this.
  const onReplyRef = useRef(onReply);
  onReplyRef.current = onReply;

  // Memoised. This renders once per message in the thread, and an unmemoised
  // Gesture.Pan() meant a fresh handler for every row on every render — and the
  // composer re-renders this screen on each keystroke.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .runOnJS(true)
        .activeOffsetX(14)
        .failOffsetY([-16, 16])
        .onUpdate((e) => {
          const x = Math.max(0, Math.min(e.translationX, SWIPE_MAX));
          dragX.current = x;
          tx.setValue(x);
        })
        .onEnd(() => {
          if (dragX.current >= SWIPE_THRESHOLD) onReplyRef.current();
          dragX.current = 0;
          Animated.spring(tx, { toValue: 0, useNativeDriver: true, bounciness: 8, speed: 18 }).start();
        }),
    [enabled, tx],
  );

  const iconStyle = {
    opacity: tx.interpolate({ inputRange: [0, SWIPE_THRESHOLD], outputRange: [0, 1], extrapolate: 'clamp' as const }),
    transform: [
      { scale: tx.interpolate({ inputRange: [0, SWIPE_THRESHOLD], outputRange: [0.6, 1], extrapolate: 'clamp' as const }) },
    ],
  };

  return (
    <View>
      <Animated.View style={[swipeStyles.icon, iconStyle]} pointerEvents="none">
        <Ionicons name="arrow-undo" size={18} color={colors.primary} />
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View style={{ transform: [{ translateX: tx }] }}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

const swipeStyles = StyleSheet.create({
  icon: {
    position: 'absolute',
    left: 14,
    top: 0,
    bottom: 0,
    width: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default function DiscussionDetailScreen({ route, navigation }: any) {
  const { discussionId, question: questionParam } = route.params;
  const { t } = useTranslation();
  const cName = useCountryName();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors, insets.top, insets.bottom), [colors, insets.top, insets.bottom]);
  const profile = useAuthStore((s) => s.profile);
  const { incrementReplyCount, toggleSaved, setAcceptedReply } = useFeedStore();
  const [discussion, setDiscussion] = useState<Discussion | null>(null);
  const [replies, setReplies] = useState<Reply[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [accepting, setAccepting] = useState(false);
  const [replyingTo, setReplyingTo] = useState<Reply | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [reportReply, setReportReply] = useState<Reply | null>(null);
  // Question attachment (photo/video) can be folded away to free up chat space.
  const [mediaCollapsed, setMediaCollapsed] = useState(false);
  // The real keyboard height, straight from the Android IME window insets.
  // React Native's own Keyboard events reported 0 here and the window never
  // resized, so neither could be used; WindowInsets is the one source that
  // does not depend on softInputMode or on edge-to-edge being off.
  const keyboard = useAnimatedKeyboard();
  const liftStyle = useAnimatedStyle(() => ({ paddingBottom: keyboard.height.value }));
  // Mirrored into state so the composer can drop its bottom safe-area inset
  // while the keyboard is up (the nav bar is behind it at that point).
  const [imeHeight, setImeHeight] = useState(0);
  useAnimatedReaction(
    () => keyboard.height.value,
    (h, prev) => { if (h !== prev) runOnJS(setImeHeight)(h); },
  );
  const replyBlocked = (profile?.commentBlockedUntil ?? 0) > Date.now();
  const listRef = useRef<FlatList>(null);
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  // Keyed on the id, not mounted once. All four tab stacks register both
  // DiscussionDetail and UserProfile, and `navigation.navigate` to a route
  // already in the stack does not push a second copy — it returns to the
  // existing screen and swaps its params. So question A → its author's profile
  // → one of their other questions landed back on this instance with B's id in
  // route.params and A still in state: B's title in the header, A's body and
  // A's answers below it.
  useEffect(() => {
    loadAll();
  }, [discussionId]);

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const disc = await fetchDiscussionById(discussionId);
      if (disc) setDiscussion(disc);
      const reps = await fetchReplies(discussionId);
      setReplies(reps);
    } catch (e: any) {
      setError(e.message ?? t('errors.generic'));
    } finally {
      setLoading(false);
    }
  }

  // Telegram-style chat: messages stay in a flat chronological stream. A reply
  // to a specific message just references it (parentReplyId) and shows a quote;
  // this map lets a bubble render the quoted message and jump to it.
  const visibleReplies = useWithoutBlocked(replies, (r) => r.authorId);

  const replyById = useMemo(() => {
    const m = new Map<string, Reply>();
    for (const r of replies) m.set(r.id, r);
    return m;
  }, [replies]);

  const isAnswered = !!discussion?.acceptedReplyId;
  const isQuestionAuthor = discussion?.authorId === profile?.uid;

  async function sendReply() {
    if (!text.trim() || !profile || !discussion) return;
    setSending(true);
    setSendError('');
    try {
      const replyData: Omit<Reply, 'id' | 'createdAt'> = {
        discussionId,
        authorId: profile.uid,
        authorName: `${profile.firstName} ${profile.lastName}`,
        authorPhoto: profile.photoURL ?? '',
        authorNationality: profile.nationality,
        authorCountryCode: profile.countryCode,
        text: text.trim(),
        likes: [],
        dislikes: [],
        parentReplyId: replyingTo?.id ?? null,
      };

      const replyId = await addReply(discussionId, replyData);

      // Notify whoever is being answered: the parent reply's author for a
      // threaded reply, otherwise the question author.
      //
      // Not awaited into the failure path, like notifyMentions below it. The
      // rules only check the question author's block list when a reply is
      // written, so answering someone who blocked you succeeds — and then the
      // notification addressed to them is refused by `hasBlockedMe`. Awaited
      // bare, that refusal threw past the optimistic insert below: the reply
      // was already in Firestore, but the author was shown an error and an
      // empty box, and usually wrote the whole thing again.
      const recipientId = replyingTo?.authorId ?? discussion.authorId;
      if (recipientId !== profile.uid) {
        createNotification({
          toUserId: recipientId,
          fromUserId: profile.uid,
          fromUserName: `${profile.firstName} ${profile.lastName}`,
          fromUserPhoto: profile.photoURL ?? '',
          discussionId,
          discussionQuestion: discussion.question,
        }).catch(() => {});
      }

      notifyMentions({
        text: replyData.text,
        from: { uid: profile.uid, name: `${profile.firstName} ${profile.lastName}`, photo: profile.photoURL ?? '' },
        discussion: { id: discussionId, question: discussion.question },
      }).catch(() => {});

      setReplies((prev) => [
        ...prev,
        { id: replyId, ...replyData, createdAt: Date.now() },
      ]);
      incrementReplyCount(discussionId);
      setText('');
      setReplyingTo(null);
      stickToEnd.current = true;
      scrollToBottom();
    } catch (e: any) {
      setSendError(e?.message ?? t('errors.generic'));
    } finally {
      setSending(false);
    }
  }

  async function handleVote(reply: Reply, vote: 'like' | 'dislike') {
    if (!profile?.uid || reply.authorId === profile.uid) return;
    const uid = profile.uid;
    const liked = reply.likes?.includes(uid) ?? false;
    const disliked = reply.dislikes?.includes(uid) ?? false;

    function applyVote(r: Reply): Reply {
      let likes = (r.likes ?? []).filter((id) => id !== uid);
      let dislikes = (r.dislikes ?? []).filter((id) => id !== uid);
      if (vote === 'like' && !liked) likes = [...likes, uid];
      if (vote === 'dislike' && !disliked) dislikes = [...dislikes, uid];
      return { ...r, likes, dislikes };
    }

    const prevReplies = replies;
    setReplies((prev) => prev.map((r) => (r.id === reply.id ? applyVote(r) : r)));
    try {
      await voteReply(discussionId, reply.id, uid, vote, { liked, disliked });
    } catch {
      setReplies(prevReplies);
    }
  }

  function confirmAccept(reply: Reply) {
    Alert.alert(
      t('discussion.confirmAcceptTitle'),
      t('discussion.confirmAccept'),
      [
        { text: t('discussion.no'), style: 'cancel' },
        { text: t('discussion.yes'), onPress: () => handleAccept(reply) },
      ],
    );
  }

  async function handleAccept(reply: Reply) {
    if (!profile || !discussion || accepting || discussion.acceptedReplyId) return;
    setAccepting(true);
    const prevDiscussion = discussion;
    setDiscussion({
      ...discussion,
      acceptedReplyId: reply.id,
      acceptedReplyText: reply.text,
      acceptedReplyAuthorName: reply.authorName,
    });
    try {
      await acceptReply(discussionId, reply.id, reply.text, reply.authorName);
      setAcceptedReply(discussionId, reply.id, reply.text, reply.authorName);
      if (reply.authorId !== profile.uid) {
        // Best-effort, like every other notification. Awaited bare it sat
        // inside this try: the accept is already written and irreversible by
        // then — the rules make acceptedReplyId immutable — so a refused
        // notification would roll the accept back on screen and raise an alert
        // over a thread that is, in fact, answered. The notification is the
        // smaller half of this operation and must not speak for the larger.
        createNotification(
          {
            toUserId: reply.authorId,
            fromUserId: profile.uid,
            fromUserName: `${profile.firstName} ${profile.lastName}`,
            fromUserPhoto: profile.photoURL ?? '',
            discussionId,
            discussionQuestion: discussion.question,
          },
          'accepted',
        ).catch(() => {});
      }
    } catch (e: any) {
      setDiscussion(prevDiscussion);
      Alert.alert(t('errors.generic'), e?.message ?? '');
    } finally {
      setAccepting(false);
    }
  }

  const isSaved = discussion?.savedBy?.includes(profile?.uid ?? '') ?? false;

  async function handleSave() {
    if (!profile?.uid || !discussion) return;
    const saved = discussion.savedBy?.includes(profile.uid) ?? false;
    setDiscussion((prev) => {
      if (!prev) return prev;
      const savedBy = prev.savedBy ?? [];
      return {
        ...prev,
        savedBy: saved ? savedBy.filter((id) => id !== profile.uid) : [...savedBy, profile.uid],
      };
    });
    toggleSaved(discussion.id, profile.uid);
    try {
      if (saved) await unsaveDiscussion(profile.uid, discussion.id);
      else await saveDiscussion(profile.uid, discussion.id);
    } catch {
      setDiscussion((prev) => {
        if (!prev) return prev;
        const savedBy = prev.savedBy ?? [];
        return {
          ...prev,
          savedBy: saved ? [...savedBy, profile.uid] : savedBy.filter((id) => id !== profile.uid),
        };
      });
      toggleSaved(discussion.id, profile.uid);
    }
  }

  const flag = getFlagEmoji;

  function startReplyTo(reply: Reply) {
    setReplyingTo(reply);
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  function openProfile(userId?: string) {
    // A deleted author has no profile to open.
    if (!userId || isDeletedAuthor(userId)) return;
    navigation.navigate('UserProfile', { userId });
  }

  // Telegram-style: after sending, land the new message just above the composer.
  // Fires several times across the keyboard/layout settle window because a single
  // scroll can run before the row (or the keyboard resize) has finished laying out
  // — that's why the first message used to only move after the second.
  function scrollToBottom() {
    const jump = () => listRef.current?.scrollToEnd({ animated: true });
    requestAnimationFrame(jump);
    setTimeout(jump, 80);
    setTimeout(jump, 250);
    setTimeout(jump, 500);
  }

  // Set true right before a new message renders; the list's onContentSizeChange
  // then scrolls to the very bottom *after* the row is laid out (a plain timeout
  // races the render, so the first message wouldn't move until the next one).
  const stickToEnd = useRef(false);

  // Jump to a quoted message and briefly flash it (Telegram-style).
  //
  // Indexed against the list that is actually rendered. It used to search
  // `replies`, which still holds everything useWithoutBlocked filters out, so
  // the index addressed the wrong row at best — and past the end of the data at
  // worst, where VirtualizedList throws `scrollToIndex out of range`. The
  // onScrollToIndexFailed handler below does not catch that one: it covers a
  // cell that has not been measured yet, and this invariant fires before it.
  // Two replies from a blocked author ahead of the quoted one were enough.
  //
  // A quote whose message is not in the rendered list now simply does not jump.
  // The quote itself still shows — hiding it would leave holes in the thread,
  // and how a blocked person's text should appear inside somebody else's quote
  // is a separate question from this crash.
  function scrollToMessage(id: string) {
    const idx = visibleReplies.findIndex((r) => r.id === id);
    if (idx < 0) return;
    listRef.current?.scrollToIndex({ index: idx, viewPosition: 0.4, animated: true });
    setHighlightedId(id);
    setTimeout(() => setHighlightedId((cur) => (cur === id ? null : cur)), 1500);
  }

  async function submitReplyReport(reason: ReportReason) {
    const r = reportReply;
    setReportReply(null);
    if (!r || !profile?.uid) return;
    try {
      await createReport({
        targetType: 'reply',
        targetId: r.id,
        targetPath: `discussions/${discussionId}/replies/${r.id}`,
        targetTitle: r.text,
        targetAuthorId: r.authorId,
        reportedBy: profile.uid,
        reason,
      });
      Alert.alert(t('report.sentTitle'), t('report.sentMessage'));
    } catch {
      Alert.alert(t('errors.generic'));
    }
  }

  function renderReply({ item }: { item: Reply }) {
    const isMe = item.authorId === profile?.uid;
    const isAccepted = item.id === discussion?.acceptedReplyId;
    const isHighlighted = item.id === highlightedId;
    const liked = item.likes?.includes(profile?.uid ?? '') ?? false;
    const disliked = item.dislikes?.includes(profile?.uid ?? '') ?? false;
    const likeCount = item.likes?.length ?? 0;
    const dislikeCount = item.dislikes?.length ?? 0;
    const canAccept = isQuestionAuthor && !isAnswered && !isMe;
    const parent = item.parentReplyId ? replyById.get(item.parentReplyId) : undefined;

    return (
      <SwipeToReply enabled={!isAnswered && !replyBlocked} onReply={() => startReplyTo(item)}>
      <View style={[styles.msgRow, isMe ? styles.msgRowMe : styles.msgRowOther]}>
        {!isMe && (
          <Avatar
            photoURL={item.authorPhoto}
            name={item.authorName}
            size={30}
            onPress={() => openProfile(item.authorId)}
          />
        )}
        <View style={styles.msgContent}>
          <TouchableOpacity
            activeOpacity={isMe ? 1 : 0.85}
            delayLongPress={300}
            onLongPress={!isMe ? () => setReportReply(item) : undefined}
            style={[
              styles.bubble,
              isMe ? styles.bubbleMe : styles.bubbleOther,
              isAccepted && styles.bubbleAccepted,
              isHighlighted && styles.bubbleHighlight,
            ]}
          >
            {isAccepted && (
              <View style={styles.acceptedHeader}>
                <Ionicons name="checkmark-circle" size={14} color={colors.success} />
                <Text style={styles.acceptedHeaderText}>{t('discussion.acceptedAnswer')}</Text>
              </View>
            )}
            {!isMe && (
              <Text
                style={styles.bubbleAuthor}
                numberOfLines={1}
                onPress={() => openProfile(item.authorId)}
                suppressHighlighting
              >
                {item.authorName}  {flag(item.authorCountryCode)}
              </Text>
            )}
            {parent && (
              <TouchableOpacity
                style={[styles.quote, isMe && !isAccepted && styles.quoteMe]}
                onPress={() => scrollToMessage(parent.id)}
                activeOpacity={0.7}
              >
                <Text style={[styles.quoteAuthor, isMe && !isAccepted && styles.quoteTextMe]} numberOfLines={1}>
                  {parent.authorName}
                </Text>
                <Text userContent style={[styles.quoteText, isMe && !isAccepted && styles.quoteTextMe]} numberOfLines={1}>
                  {parent.text}
                </Text>
              </TouchableOpacity>
            )}
            <Text userContent style={[styles.msgText, isMe && !isAccepted && styles.msgTextMe]}>{item.text}</Text>
          </TouchableOpacity>

          <View style={[styles.msgActions, isMe ? styles.msgActionsMe : styles.msgActionsOther]}>
            {!isMe && (
              <>
                <TouchableOpacity
                  style={styles.voteBtn}
                  onPress={() => handleVote(item, 'like')}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons
                    name={liked ? 'thumbs-up' : 'thumbs-up-outline'}
                    size={15}
                    color={liked ? colors.primary : colors.textSecondary}
                  />
                  {likeCount > 0 && (
                    <Text style={[styles.voteCount, liked && { color: colors.primary }]}>{likeCount}</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.voteBtn}
                  onPress={() => handleVote(item, 'dislike')}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons
                    name={disliked ? 'thumbs-down' : 'thumbs-down-outline'}
                    size={15}
                    color={disliked ? colors.notification : colors.textSecondary}
                  />
                  {dislikeCount > 0 && (
                    <Text style={[styles.voteCount, disliked && { color: colors.notification }]}>{dislikeCount}</Text>
                  )}
                </TouchableOpacity>
              </>
            )}
            {canAccept && (
              <TouchableOpacity
                style={styles.acceptBtn}
                onPress={() => confirmAccept(item)}
                disabled={accepting}
              >
                <Ionicons name="checkmark-circle-outline" size={14} color={colors.success} />
                <Text style={styles.acceptBtnText}>{t('discussion.markHelped')}</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
      </SwipeToReply>
    );
  }

  // Memoized so typing in the composer (which re-renders the screen on every
  // keystroke) doesn't rebuild the question header — otherwise its expo-image
  // photo/avatar gets a fresh source object each render and replays its fade
  // transition, making the attached image flicker on every character.
  const questionHeader = useMemo(() => {
    if (!discussion) return null;
    return (
      <View style={[styles.questionBlock, styles.questionHeaderInList, isAnswered && styles.questionBlockAnswered]}>
        <TouchableOpacity
          style={styles.questionAuthorRow}
          activeOpacity={0.7}
          onPress={() => navigation.navigate('UserProfile', { userId: discussion.authorId })}
        >
          <Avatar photoURL={discussion.authorPhoto} name={discussion.authorName} size={40} />
          <View style={{ flex: 1 }}>
            <Text style={styles.qAuthorName}>{discussion.authorName}</Text>
            <Text style={styles.qAuthorMeta}>
              {getFlagEmoji(discussion.authorCountryCode)}  {cName(discussion.authorCountryCode, discussion.authorNationality)}
            </Text>
          </View>
          {isAnswered && (
            <View style={styles.answeredBadge}>
              <Ionicons name="checkmark-circle" size={14} color="#fff" />
              <Text style={styles.answeredBadgeText}>{t('forum.answered')}</Text>
            </View>
          )}
        </TouchableOpacity>
        <Text userContent style={styles.questionText}>{discussion.question}</Text>
        {(discussion.videoURL || (discussion.imageURLs && discussion.imageURLs.length > 0)) ? (
          <View style={styles.attachBlock}>
            <TouchableOpacity
              style={styles.attachBtn}
              activeOpacity={0.7}
              onPress={() => {
                LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                setMediaCollapsed((v) => !v);
              }}
            >
              <Ionicons name="attach" size={16} color={colors.secondaryText} />
              <Text style={styles.attachBtnText}>
                {t('forum.attachments')} · {(discussion.imageURLs?.length ?? 0) + (discussion.videoURL ? 1 : 0)}
              </Text>
              <Ionicons name={mediaCollapsed ? 'chevron-down' : 'chevron-up'} size={16} color={colors.secondaryText} />
            </TouchableOpacity>
            {!mediaCollapsed && discussion.videoURL ? (
              <View style={styles.questionPhotos}>
                <VideoPlayerView uri={discussion.videoURL} />
              </View>
            ) : null}
            {!mediaCollapsed && discussion.imageURLs && discussion.imageURLs.length > 0 ? (
              <View style={styles.questionPhotos}>
                <PhotoGrid images={discussion.imageURLs} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }, [discussion, isAnswered, styles, t, navigation, colors, mediaCollapsed]);

  return (
    // Lift the composer by exactly the keyboard's inset height.
    <Reanimated.View style={[styles.container, liftStyle]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.iconCircle}>
          <Ionicons name="chevron-back" size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {discussion?.question ?? questionParam ?? t('discussion.title')}
          </Text>
          {!loading ? (
            <Text style={styles.headerSubtitle}>{t('feed.replies', { count: visibleReplies.length })}</Text>
          ) : null}
        </View>
        <TouchableOpacity
          onPress={() => shareUrl(shareDiscussionUrl(discussionId), discussion?.question ?? '')}
          style={styles.iconCircle}
          accessibilityLabel={t('share.action')}
        >
          <Ionicons name="share-outline" size={18} color={colors.textSecondary} />
        </TouchableOpacity>
        <TouchableOpacity onPress={handleSave} style={styles.iconCircle}>
          <Ionicons
            name={isSaved ? 'bookmark' : 'bookmark-outline'}
            size={18}
            color={isSaved ? colors.primary : colors.textSecondary}
          />
        </TouchableOpacity>
      </View>

      {loading ? (
        <>
          <View style={[styles.questionBlock, { margin: 16 }]}>
            <Text userContent style={styles.questionText}>{questionParam}</Text>
          </View>
          <View style={styles.center}>
            <ActivityIndicator color={colors.primary} size="large" />
          </View>
        </>
      ) : error ? (
        <View style={styles.center}>
          <Text style={{ color: colors.notification, textAlign: 'center', padding: 24 }}>{error}</Text>
        </View>
      ) : (
        <>
          <FlatList
            ref={listRef}
            style={styles.list}
            data={visibleReplies}
            keyExtractor={(item) => item.id}
            renderItem={renderReply}
            contentContainerStyle={styles.repliesList}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            onContentSizeChange={() => {
              // Keep pinning to the bottom while "sticking" (set on send). Doesn't
              // reset here so late layout changes (e.g. the header image loading)
              // still land at the bottom; the user's own scroll releases it.
              if (stickToEnd.current) listRef.current?.scrollToEnd({ animated: true });
            }}
            onScrollBeginDrag={() => { stickToEnd.current = false; }}
            ListHeaderComponent={questionHeader}
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({
                offset: Math.max(0, info.averageItemLength * info.index),
                animated: true,
              });
              setTimeout(
                () => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.4 }),
                300,
              );
            }}
            ListEmptyComponent={
              <View style={styles.emptyReplies}>
                <Text style={styles.emptyText}>{t('discussion.firstReply')}</Text>
              </View>
            }
          />
        </>
      )}

      {sendError ? (
        <Text style={styles.sendErrorText}>{sendError}</Text>
      ) : null}
      {replyingTo ? (
        <View style={styles.replyingToBar}>
          <Ionicons name="arrow-undo-outline" size={14} color={colors.secondaryText} />
          <Text style={styles.replyingToText} numberOfLines={1}>
            {t('discussion.replyingTo', { name: replyingTo.authorName })}
          </Text>
          <TouchableOpacity
            onPress={() => setReplyingTo(null)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
      ) : null}
      {isAnswered ? null : replyBlocked ? (
        <View style={[styles.blockedBar, imeHeight > 0 && { paddingBottom: 12 }]}>
          <Ionicons name="lock-closed" size={16} color={colors.notification} />
          <Text style={styles.blockedText}>{t('moderation.blockedBanner')}</Text>
        </View>
      ) : (
        <View style={[styles.inputBar, imeHeight > 0 && { paddingBottom: 12 }]}>
          <TextInput
            ref={inputRef}
            style={styles.input}
            userContent
            placeholder={t('discussion.replyPlaceholder')}
            placeholderTextColor={colors.textSecondary}
            value={text}
            onChangeText={(v) => { setText(v); if (sendError) setSendError(''); }}
            multiline
            maxLength={1000}
          />
          <TouchableOpacity
            style={[styles.sendBtn, (!text.trim() || sending) && styles.sendBtnDisabled]}
            onPress={sendReply}
            disabled={!text.trim() || sending}
          >
            {sending
              ? <ActivityIndicator color="#fff" size="small" />
              : <Ionicons name="arrow-up" size={22} color="#fff" />
            }
          </TouchableOpacity>
        </View>
      )}

      <ReportSheet
        visible={reportReply !== null}
        onClose={() => setReportReply(null)}
        onSubmit={submitReplyReport}
      />
    </Reanimated.View>
  );
}

function makeStyles(c: ColorPalette, topInset: number, bottomInset: number) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingTop: topInset + 12,
      paddingBottom: 12,
      backgroundColor: c.surface,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      gap: 12,
    },
    iconCircle: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: c.muted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerCenter: { flex: 1 },
    headerTitle: {
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
    },
    headerSubtitle: {
      fontSize: Typography.fontSizeXS,
      color: c.textSecondary,
      marginTop: 1,
    },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    questionBlock: {
      backgroundColor: c.surface,
      padding: 16,
      borderRadius: 20,
      borderWidth: 1.5,
      borderColor: c.primary + '2E',
      shadowColor: c.primary,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.08,
      shadowRadius: 16,
      elevation: 2,
    },
    // The pinned question is a card inside the list (Figma) — it scrolls with the
    // thread and keeps a small gap above the first reply.
    questionHeaderInList: { marginTop: 4, marginBottom: 8 },
    questionBlockAnswered: {
      backgroundColor: c.successTint,
      borderColor: c.success,
    },
    questionAuthorRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 12, gap: 12 },
    qAuthorName: {
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.textPrimary,
    },
    qAuthorMeta: { fontSize: Typography.fontSizeSM, color: c.textSecondary },
    answeredBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      backgroundColor: c.success,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 10,
    },
    answeredBadgeText: {
      color: '#fff',
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightSemiBold,
    },
    questionText: {
      fontSize: Typography.fontSizeLG,
      color: c.textPrimary,
      lineHeight: 26,
      fontWeight: Typography.fontWeightMedium,
    },
    questionPhotos: { marginTop: 12 },
    attachBlock: { marginTop: 12 },
    attachBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 12,
      backgroundColor: c.primaryLight,
      borderWidth: 1,
      borderColor: c.border,
    },
    attachBtnText: {
      fontSize: Typography.fontSizeSM,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.secondaryText,
    },
    list: { flex: 1 },
    repliesList: { padding: 16, gap: 10, flexGrow: 1 },
    emptyReplies: { alignItems: 'center', paddingTop: 40 },
    emptyText: { fontSize: Typography.fontSizeMD, color: c.textSecondary },
    msgRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
    msgRowMe: { justifyContent: 'flex-end' },
    msgRowOther: { justifyContent: 'flex-start' },
    msgContent: { maxWidth: '82%' },
    bubble: {
      borderRadius: 18,
      paddingVertical: 9,
      paddingHorizontal: 13,
    },
    bubbleOther: {
      backgroundColor: c.surface,
      borderBottomLeftRadius: 4,
      borderWidth: 1,
      borderColor: c.border,
      alignSelf: 'flex-start',
    },
    bubbleMe: {
      backgroundColor: c.primary,
      borderBottomRightRadius: 4,
      alignSelf: 'flex-end',
    },
    bubbleAccepted: {
      backgroundColor: c.successTint,
      borderColor: c.success,
      borderWidth: 1.5,
    },
    bubbleHighlight: {
      borderColor: c.accent,
      borderWidth: 2,
    },
    acceptedHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      marginBottom: 6,
    },
    acceptedHeaderText: {
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.success,
    },
    bubbleAuthor: {
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.primary,
      marginBottom: 4,
    },
    quote: {
      borderLeftWidth: 3,
      borderLeftColor: c.primary,
      backgroundColor: c.primaryLight,
      borderRadius: 6,
      paddingVertical: 5,
      paddingHorizontal: 8,
      marginBottom: 6,
      gap: 2,
    },
    quoteMe: {
      borderLeftColor: '#fff',
      backgroundColor: 'rgba(255,255,255,0.18)',
    },
    quoteAuthor: {
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.secondaryText,
    },
    quoteText: {
      fontSize: Typography.fontSizeXS,
      color: c.textSecondary,
    },
    quoteTextMe: { color: 'rgba(255,255,255,0.92)' },
    msgText: { fontSize: Typography.fontSizeMD, color: c.textPrimary, lineHeight: 21 },
    msgTextMe: { color: '#fff' },
    msgActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
      marginTop: 5,
      paddingHorizontal: 4,
    },
    msgActionsMe: { justifyContent: 'flex-end' },
    msgActionsOther: { justifyContent: 'flex-start' },
    voteBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    voteCount: {
      fontSize: Typography.fontSizeXS,
      color: c.textSecondary,
      fontWeight: Typography.fontWeightMedium,
    },
    acceptBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.success,
    },
    acceptBtnText: {
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.success,
    },
    replyingToBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 8,
      backgroundColor: c.primaryLight,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    replyingToText: {
      flex: 1,
      fontSize: Typography.fontSizeSM,
      color: c.secondaryText,
      fontWeight: Typography.fontWeightMedium,
    },
    sendErrorText: {
      fontSize: Typography.fontSizeSM,
      color: c.notification,
      paddingHorizontal: 20,
      paddingVertical: 6,
      backgroundColor: c.surface,
    },
    inputBar: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      paddingHorizontal: 16,
      paddingVertical: 12,
      paddingBottom: Math.max(bottomInset, 12),
      backgroundColor: c.surface,
      borderTopWidth: 1,
      borderTopColor: c.border,
      gap: 10,
    },
    input: {
      flex: 1,
      backgroundColor: c.muted,
      borderWidth: 1,
      borderColor: 'transparent',
      borderRadius: 20,
      paddingHorizontal: 16,
      paddingVertical: 10,
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
      maxHeight: 100,
    },
    sendBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendBtnDisabled: { opacity: 0.4 },
    blockedBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 14,
      paddingBottom: Math.max(bottomInset, 12) + 2,
      borderTopWidth: 1,
      borderTopColor: c.border,
      backgroundColor: c.surface,
    },
    blockedText: { flex: 1, color: c.notification, fontSize: Typography.fontSizeSM },
  });
}
