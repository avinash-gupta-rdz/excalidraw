import { api } from "./api";
import { Field, Form, Message } from "./ui";

import type { User } from "./api";

export const SignInForm = ({
  onSignIn,
}: {
  onSignIn: (user: User) => void;
}) => (
  <Form
    action="Sign in"
    onSubmit={async ({ username, password }) =>
      onSignIn(await api.signIn(username, password))
    }
  >
    <Field
      label="Username"
      name="username"
      autoComplete="username"
      autoCapitalize="none"
      autoFocus
    />
    <Field
      label="Password"
      name="password"
      type="password"
      autoComplete="current-password"
    />
  </Form>
);

const NewPasswordFields = () => (
  <>
    <Field
      label="New password (at least 12 characters)"
      name="password"
      type="password"
      autoComplete="new-password"
      minLength={12}
    />
    <Field
      label="The same password again"
      name="repeated"
      type="password"
      autoComplete="new-password"
    />
  </>
);

const checkRepeated = (password: string, repeated: string) => {
  if (password !== repeated) {
    throw new Error("The two passwords are different");
  }
};

/** The page of an invite or a password reset link. */
export const RedeemLinkPage = ({
  kind,
  token,
  onSignIn,
}: {
  kind: "invite" | "reset";
  token: string;
  onSignIn: (user: User) => void;
}) => (
  <Message
    title={kind === "invite" ? "Create your account" : "Set a new password"}
  >
    <Form
      action={kind === "invite" ? "Create account" : "Set password"}
      onSubmit={async ({ username = "", password, repeated }) => {
        checkRepeated(password, repeated);
        onSignIn(await api.redeemLink(token, username, password));
      }}
    >
      {kind === "invite" && (
        <Field
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoFocus
        />
      )}
      <NewPasswordFields />
    </Form>
  </Message>
);

export const ChangePasswordForm = ({ onDone }: { onDone: () => void }) => (
  <Form
    action="Change password"
    onSubmit={async ({ current, password, repeated }) => {
      checkRepeated(password, repeated);
      await api.changePassword(current, password);
      onDone();
    }}
  >
    <Field
      label="Current password"
      name="current"
      type="password"
      autoComplete="current-password"
    />
    <NewPasswordFields />
  </Form>
);
