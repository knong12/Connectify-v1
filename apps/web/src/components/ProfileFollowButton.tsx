import { useRef, useState } from 'react';
import { UserCheck, UserPlus } from 'lucide-react';
import { fetchUserProfile, followUser, unfollowUser, type UserProfileResponse } from '../lib/api';

type Props = {
  userId: string;
  displayName: string;
  initialFollowing: boolean;
  onUpdated: (profile: UserProfileResponse) => void;
};

export default function ProfileFollowButton({ userId, displayName, initialFollowing, onUpdated }: Props) {
  const [isFollowing, setIsFollowing] = useState(initialFollowing);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function toggleFollow() {
    if (inFlight.current) return;
    const token = localStorage.getItem('connectify_app_token');
    if (!token) {
      setError('Please sign in again to update following.');
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      await (isFollowing ? unfollowUser(token, userId) : followUser(token, userId));
      setIsFollowing(!isFollowing);
      try {
        const updated = await fetchUserProfile(token, userId);
        setIsFollowing(updated.viewer.isFollowing);
        onUpdated(updated);
      } catch {
        setError('Following updated, but the follower list could not refresh. Reload to see it.');
      }
    } catch {
      setError('Could not update following. Please try again.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <div className="profile-follow-action">
    <button className={isFollowing ? 'button button-secondary' : 'button'} type="button"
      disabled={pending} aria-label={`${isFollowing ? 'Unfollow' : 'Follow'} ${displayName}`}
      aria-busy={pending} onClick={() => void toggleFollow()}>
      {isFollowing ? <UserCheck size={16} aria-hidden="true" /> : <UserPlus size={16} aria-hidden="true" />}
      {pending ? 'Updating...' : isFollowing ? 'Unfollow' : 'Follow'}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
