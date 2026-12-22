import {
  ConfirmSignUpCommand,
  GetUserCommand,
  InitiateAuthCommand,
  ResendConfirmationCodeCommand,
  SignUpCommand,
  ForgotPasswordCommand,
  ConfirmForgotPasswordCommand,
  RespondToAuthChallengeCommand,
  type AuthenticationResultType,
} from '@aws-sdk/client-cognito-identity-provider'
import { getSdkPlatformWithToken, platformId } from '@/lib/apiClient'
import { cognitoClient, getCognitoConfig } from './config'
import type { AuthTokens } from './token-manager'

export type { AuthTokens }

/**
 * The password was accepted and Cognito now asks for the authenticator app's
 * code. Pass `challenge` to {@link completeMfaSignIn} with that code.
 */
export class MfaRequiredError extends Error {
  readonly challenge: MfaChallenge

  constructor(challenge: MfaChallenge) {
    super('Cognito sign-in requires a verification code')
    this.name = 'MfaRequiredError'
    this.challenge = challenge
  }
}

export interface MfaChallenge {
  session: string
  /** The name Cognito expects the answer under; an email alias is not always it. */
  username: string
}

export async function signInWithCredentials(
  username: string,
  password: string,
): Promise<AuthTokens> {
  const config = getCognitoConfig()
  const client = cognitoClient()

  const response = await client.send(
    new InitiateAuthCommand({
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: config.clientId,
      AuthParameters: {
        USERNAME: username,
        PASSWORD: password,
      },
    }),
  )

  if (response.ChallengeName === 'SOFTWARE_TOKEN_MFA' && response.Session) {
    throw new MfaRequiredError({
      session: response.Session,
      username: response.ChallengeParameters?.USER_ID_FOR_SRP ?? username,
    })
  }

  return finishSignIn(response.AuthenticationResult, username)
}

export async function completeMfaSignIn(
  challenge: MfaChallenge,
  code: string,
): Promise<AuthTokens> {
  const response = await cognitoClient().send(
    new RespondToAuthChallengeCommand({
      ChallengeName: 'SOFTWARE_TOKEN_MFA',
      ClientId: getCognitoConfig().clientId,
      Session: challenge.session,
      ChallengeResponses: {
        USERNAME: challenge.username,
        SOFTWARE_TOKEN_MFA_CODE: code,
      },
    }),
  )

  return finishSignIn(response.AuthenticationResult, challenge.username)
}

async function finishSignIn(
  result: AuthenticationResultType | undefined,
  username: string,
): Promise<AuthTokens> {
  if (!result?.AccessToken) {
    throw new Error('No Access Token')
  }

  const client = cognitoClient()
  const { AccessToken, ExpiresIn, RefreshToken } = result

  // Get user info
  const userResponse = await client.send(
    new GetUserCommand({ AccessToken }),
  )

  const email =
    userResponse.UserAttributes?.find((attr) => attr.Name === 'email')?.Value ?? ''
  // Sign-in accepts an email alias, so trust Cognito for the account's username.
  const resolvedUsername = userResponse.Username ?? username

  // Register with platform
  const sdk = getSdkPlatformWithToken(AccessToken)
  const { signIn: user } = await sdk.signInOrSignUp({
    platformId,
    accessToken: AccessToken,
    allowSignUp: true,
  })

  return {
    accessToken: AccessToken,
    refreshToken: RefreshToken ?? '',
    expiresAt: Math.floor(Date.now() / 1000 + (ExpiresIn ?? 3600)),
    userId: user.id,
    email,
    username: resolvedUsername,
  }
}

export async function signInWithHostedUiCode(
  code: string,
  codeVerifier: string,
  redirectUri: string,
): Promise<AuthTokens> {
  const config = getCognitoConfig()

  if (!config.hostedUiDomain) {
    throw new Error('VITE_COGNITO_HOSTED_UI_DOMAIN is required for Hosted UI')
  }

  const domain = config.hostedUiDomain.replace(/^https?:\/\//, '')
  const tokenUrl = new URL('/oauth2/token', `https://${domain}`)
  const body = new URLSearchParams()
  body.set('grant_type', 'authorization_code')
  body.set('client_id', config.clientId)
  body.set('code', code)
  body.set('redirect_uri', redirectUri)
  body.set('code_verifier', codeVerifier)

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })

  const tokenResponse = (await response.json().catch(() => null)) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    error?: string
  } | null

  if (!response.ok || !tokenResponse?.access_token) {
    throw new Error(tokenResponse?.error || 'Hosted UI token exchange failed')
  }

  const userInfoResponse = await fetch(new URL('/oauth2/userInfo', `https://${domain}`), {
    headers: {
      Authorization: `Bearer ${tokenResponse.access_token}`,
    },
  })

  const userInfo = (await userInfoResponse.json().catch(() => null)) as {
    sub?: string
    username?: string
    email?: string
  } | null

  if (!userInfoResponse.ok || !userInfo) {
    throw new Error('Hosted UI user info request failed')
  }

  const email = userInfo.email ?? ''
  const username = userInfo.username || email || userInfo.sub || ''

  const sdk = getSdkPlatformWithToken(tokenResponse.access_token)
  const { signIn: user } = await sdk.signInOrSignUp({
    platformId,
    accessToken: tokenResponse.access_token,
    allowSignUp: true,
  })

  return {
    accessToken: tokenResponse.access_token,
    refreshToken: tokenResponse.refresh_token ?? '',
    expiresAt: Math.floor(Date.now() / 1000 + (tokenResponse.expires_in ?? 3600)),
    userId: user.id,
    email,
    username,
  }
}

export async function signUpWithCredentials(
  username: string,
  email: string,
  password: string,
): Promise<void> {
  const config = getCognitoConfig()
  const client = cognitoClient()

  await client.send(
    new SignUpCommand({
      ClientId: config.clientId,
      Username: username,
      Password: password,
      UserAttributes: [{ Name: 'email', Value: email }],
    }),
  )
}

export async function confirmSignUpWithCode(
  username: string,
  code: string,
): Promise<void> {
  const config = getCognitoConfig()
  const client = cognitoClient()

  await client.send(
    new ConfirmSignUpCommand({
      ClientId: config.clientId,
      Username: username,
      ConfirmationCode: code,
    }),
  )
}

export async function resendSignUpConfirmationCode(
  username: string,
): Promise<void> {
  const config = getCognitoConfig()
  const client = cognitoClient()

  await client.send(
    new ResendConfirmationCodeCommand({
      ClientId: config.clientId,
      Username: username,
    }),
  )
}

export async function forgotPassword(usernameOrEmail: string): Promise<void> {
  const config = getCognitoConfig()
  const client = cognitoClient()

  await client.send(
    new ForgotPasswordCommand({
      ClientId: config.clientId,
      Username: usernameOrEmail,
    }),
  )
}

export async function resetPasswordWithToken(
  username: string,
  token: string,
  newPassword: string,
): Promise<void> {
  const config = getCognitoConfig()
  const client = cognitoClient()

  await client.send(
    new ConfirmForgotPasswordCommand({
      ClientId: config.clientId,
      Username: username,
      ConfirmationCode: token,
      Password: newPassword,
    }),
  )
}
