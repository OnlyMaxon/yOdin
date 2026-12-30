import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  View,
  TouchableOpacity,
  StyleSheet,
  Modal,
  Animated,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Keyboard,
  ScrollView,
  Alert,
} from 'react-native';
import TextInput from '../components/AppTextInput';
import Text from '../components/AppText';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/useAuthStore';
import { useFeedStore } from '../store/useFeedStore';
import { useToastStore } from '../store/useToastStore';
import { createDiscussion, newDiscussionId } from '../services/discussionService';
import { notifyMentions } from '../services/notificationService';
import { uploadDiscussionImages, uploadDiscussionVideo } from '../services/storageService';
import { getFlagEmoji } from '../utils/flagEmoji';
import { getErrorMessage } from '../services/errorHandler';
import Avatar from '../components/Avatar';
import MediaPicker, { AttachedVideo } from '../components/MediaPicker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../hooks/useTheme';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSheetDrag } from '../hooks/useSheetDrag';
import { ColorPalette } from '../theme/colors';
import { Typography } from '../theme/typography';

const MAX_PHOTOS = 5;

interface Props {
  visible: boolean;
  onClose: () => void;
}

export default function NewDiscussionModal({ visible, onClose }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors, insets.bottom), [colors, insets.bottom]);
  const profile = useAuthStore((s) => s.profile);
  const { prependDiscussion, bumpContent } = useFeedStore();
  const showToast = useToastStore((s) => s.show);
  const [question, setQuestion] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [video, setVideo] = useState<AttachedVideo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const slideAnim = useRef(new Animated.Value(600)).current;
  // The keyboard covers the lower half of the sheet, which is where the question
  // field sits. Padding the scroll area by its height gives the form somewhere
  // to scroll to instead of leaving the user typing blind.
  const [kbH, setKbH] = useState(0);
  // No scrollable content in this sheet, so the drag needs no scroll guard.
  const dragGesture = useSheetDrag(slideAnim, onClose);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => setKbH(e.endCoordinates?.height ?? 0));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKbH(0));
    return () => { show.remove(); hide.remove(); };
  }, []);

  useEffect(() => {
    if (visible) {
      setQuestion('');
      setImages([]);
      setVideo(null);
      setError('');
      Animated.spring(slideAnim, {
        toValue: 0,
        useNativeDriver: true,
        tension: 65,
        friction: 11,
      }).start();
    } else {
      Animated.timing(slideAnim, {
        toValue: 600,
        duration: 250,
        useNativeDriver: true,
      }).start();
    }
  }, [visible]);

  async function handlePost() {
    if (!question.trim()) { setError(t('errors.writeQuestion')); return; }
    if (!profile) return;
    Keyboard.dismiss();
    setLoading(true);
    setError('');
    try {
      const id = newDiscussionId();
      let imageURLs: string[] = [];
      let videoURL = '';
      let videoPoster = '';
      if (video) {
        try {
          const up = await uploadDiscussionVideo(profile.uid, id, video.uri, video.poster);
          videoURL = up.videoURL;
          videoPoster = up.videoPoster;
        } catch {
          // The question still goes up without it — losing the whole post over a
          // failed attachment is worse. But it is said out loud now: this used to
          // swallow the failure, so the video simply vanished and the author
          // believed it had been posted. NewPostModal already did this; the same
          // situation behaved two different ways in two places.
          //
          // An Alert rather than the inline error, because this modal closes
          // moments later and the inline message would never be read.
          Alert.alert(t('errors.videoUploadFailed'));
        }
      }
      if (images.length > 0) {
        try {
          imageURLs = await uploadDiscussionImages(profile.uid, id, images);
        } catch {
          Alert.alert(t('errors.photoUploadFailed'));
        }
      }
      const data = {
        authorId: profile.uid,
        authorName: `${profile.firstName} ${profile.lastName}`,
        authorPhoto: profile.photoURL ?? '',
        authorNationality: profile.nationality,
        authorCountryCode: profile.countryCode,
        location: profile.location,
        question: question.trim(),
        imageURLs,
        ...(videoURL ? { videoURL, videoPoster } : {}),
      };
      await createDiscussion(data, id);
      // Tells ProfileScreen its own lists are stale. Without it a freshly
      // published item would be missing from the author's own profile until
      // the staleness window expired.
      bumpContent();
      notifyMentions({
        text: question,
        from: { uid: profile.uid, name: `${profile.firstName} ${profile.lastName}`, photo: profile.photoURL ?? '' },
        discussion: { id, question: question.trim() },
      }).catch(() => {});
      prependDiscussion({ id, ...data, createdAt: Date.now(), replyCount: 0 });
      onClose();
      showToast(t('newDiscussion.published'));
    } catch (e) {
      setError(getErrorMessage(e, t));
    } finally {
      setLoading(false);
    }
  }

  const flag = getFlagEmoji(profile?.countryCode ?? '');

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={onClose} />

        <Animated.View style={[styles.sheet, { transform: [{ translateY: slideAnim }] }]}>
          {/* The drag lives on this strip alone, so it never contends with the
              form or the media picker below it. */}
          <GestureDetector gesture={dragGesture}>
            <View style={styles.grabRow}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>

          <View style={styles.header}>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 6, right: 10 }}>
              <Text style={styles.cancelText}>{t('newPost.cancel')}</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle}>{t('newDiscussion.title')}</Text>
            <TouchableOpacity
              style={[styles.publishPill, (!question.trim() || loading) && styles.publishPillDisabled]}
              onPress={handlePost}
              disabled={!question.trim() || loading}
            >
              {loading
                ? <ActivityIndicator color="#fff" size="small" />
                : <Text style={styles.publishPillText}>{t('newDiscussion.post')}</Text>
              }
            </TouchableOpacity>
          </View>

          <View style={styles.divider} />

          <ScrollView
            style={styles.scrollArea}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: kbH }}
          >
          <View style={styles.body}>
            <View style={styles.authorCol}>
              <Avatar
                photoURL={profile?.photoURL}
                name={profile ? `${profile.firstName} ${profile.lastName}` : ''}
                size={48}
                style={{ marginBottom: 6 }}
              />
              <Text style={styles.authorName} numberOfLines={1}>
                {profile?.firstName}
              </Text>
              <Text style={styles.authorFlag}>{flag}</Text>
            </View>

            <View style={styles.inputWrapper}>
              <TextInput
                style={styles.input}
                userContent
                placeholder={t('newDiscussion.placeholder')}
                placeholderTextColor={colors.textSecondary}
                value={question}
                onChangeText={setQuestion}
                multiline
                maxLength={500}
                textAlignVertical="top"
              />
              <Text style={styles.charCount}>{question.length}/500</Text>
            </View>
          </View>

          <View style={styles.photoSection}>
            <Text style={styles.sectionLabel}>{t('newPost.media')}</Text>
            <MediaPicker
              images={images}
              onChangeImages={setImages}
              video={video}
              onChangeVideo={setVideo}
              maxPhotos={MAX_PHOTOS}
            />
          </View>

          {error ? (
            <View style={styles.errorRow}>
              <Ionicons name="alert-circle-outline" size={14} color={colors.notification} />
              <Text style={styles.error}>{error}</Text>
            </View>
          ) : null}
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

function makeStyles(c: ColorPalette, bottomInset: number) {
  return StyleSheet.create({
    overlay: { flex: 1, justifyContent: 'flex-end' },
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.4)' },
    sheet: {
      backgroundColor: c.surface,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      paddingHorizontal: 20,
      paddingBottom: Math.max(bottomInset, 16) + 24,
      paddingTop: 12,
      minHeight: 320,
      maxHeight: '90%',
    },
    grabRow: { height: 28, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
    handle: {
      width: 40,
      height: 4,
      backgroundColor: c.border,
      borderRadius: 2,
    },
    scrollArea: { flexShrink: 1 },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingBottom: 16,
    },
    headerTitle: {
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
    },
    cancelText: { fontSize: Typography.fontSizeMD, color: c.textSecondary, fontWeight: Typography.fontWeightMedium },
    publishPill: {
      minWidth: 84,
      paddingHorizontal: 18,
      paddingVertical: 9,
      borderRadius: 20,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    publishPillDisabled: { backgroundColor: c.border },
    publishPillText: { color: '#fff', fontSize: Typography.fontSizeSM, fontWeight: Typography.fontWeightBold },
    divider: {
      height: 1,
      backgroundColor: c.border,
      marginBottom: 16,
    },
    body: { flexDirection: 'row', gap: 14, marginBottom: 16 },
    authorCol: { alignItems: 'center', width: 60 },
    authorName: {
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightMedium,
      color: c.textPrimary,
      textAlign: 'center',
    },
    authorFlag: { fontSize: 18, marginTop: 4 },
    inputWrapper: {
      flex: 1,
      backgroundColor: c.background,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 14,
      paddingHorizontal: 14,
      paddingTop: 12,
      paddingBottom: 8,
    },
    input: {
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
      lineHeight: 22,
      minHeight: 100,
      textAlignVertical: 'top',
    },
    charCount: {
      fontSize: Typography.fontSizeXS,
      color: c.textSecondary,
      textAlign: 'right',
      marginTop: 6,
    },
    sectionLabel: {
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.8,
      marginBottom: 10,
    },
    photoSection: { marginBottom: 16 },
    errorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginBottom: 12,
    },
    error: {
      color: c.notification,
      fontSize: Typography.fontSizeSM,
      flex: 1,
    },
  });
}
