import { useEffect, useState } from "react";

import { api } from "./api";
import { ChangePasswordForm } from "./SignIn";
import { ErrorText, LinkField, Modal } from "./ui";

import type { OtherUser, User } from "./api";

const Users = ({ me }: { me: User }) => {
  const [users, setUsers] = useState<OtherUser[]>([]);
  const [link, setLink] = useState<{ label: string; url: string } | null>(null);
  const [error, setError] = useState("");

  const attempt = async (action: () => Promise<void>) => {
    setError("");
    try {
      await action();
    } catch (error: any) {
      setError(error.message);
    }
  };
  const load = async () => setUsers(await api.listUsers());

  useEffect(() => {
    attempt(load);
  }, []);

  return (
    <section>
      <h3>People</h3>
      <ul className="sh-users">
        {users.map((user) => (
          <li key={user.id}>
            <span>
              {user.username}
              {user.isAdmin && " (administrator)"}
              {user.disabled && " (disabled)"}
            </span>
            {user.id !== me.id && (
              <>
                <button
                  type="button"
                  className="sh-button"
                  onClick={() =>
                    attempt(async () => {
                      const { url } = await api.createResetLink(user.id);
                      setLink({
                        label: `Send this to ${user.username}. It sets a new password, works once, and expires in 7 days.`,
                        url,
                      });
                    })
                  }
                >
                  Reset password
                </button>
                <button
                  type="button"
                  className="sh-button"
                  onClick={() =>
                    attempt(async () => {
                      await api.setUserDisabled(user.id, !user.disabled);
                      await load();
                    })
                  }
                >
                  {user.disabled ? "Enable" : "Disable"}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="sh-button"
        onClick={() =>
          attempt(async () => {
            const { url } = await api.invite();
            setLink({
              label:
                "Send this to one person. It makes their own account, works once, and expires in 7 days.",
              url,
            });
          })
        }
      >
        Invite someone
      </button>
      {link && <LinkField key={link.url} {...link} />}
      <ErrorText>{error}</ErrorText>
    </section>
  );
};

export const AccountDialog = ({
  user,
  onClose,
}: {
  user: User;
  onClose: () => void;
}) => {
  const [isChanged, setIsChanged] = useState(false);
  return (
    <Modal title={user.username} onClose={onClose}>
      {user.isAdmin && <Users me={user} />}
      <section>
        <h3>Password</h3>
        {isChanged ? (
          <p role="status">
            Your password is changed, and your other devices are signed out.
          </p>
        ) : (
          <ChangePasswordForm onDone={() => setIsChanged(true)} />
        )}
      </section>
      <div className="sh-form-actions">
        <button type="button" className="sh-button" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
};
