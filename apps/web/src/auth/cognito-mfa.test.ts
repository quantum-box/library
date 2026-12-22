import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeMfaSignIn,
  MfaRequiredError,
  signInWithCredentials,
} from './cognito'

const send = vi.fn()

vi.mock('./config', () => ({
  cognitoClient: () => ({ send }),
  getCognitoConfig: () => ({ clientId: 'client-id' }),
}))
vi.mock('@/lib/apiClient', () => ({
  platformId: 'platform',
  getSdkPlatformWithToken: () => ({
    signInOrSignUp: async () => ({ signIn: { id: 'library-user' } }),
  }),
}))

describe('sign-in with an authenticator app', () => {
  beforeEach(() => send.mockReset())

  it('answers the challenge and finishes signing in', async () => {
    send
      .mockResolvedValueOnce({
        ChallengeName: 'SOFTWARE_TOKEN_MFA',
        Session: 'session',
        ChallengeParameters: { USER_ID_FOR_SRP: 'person' },
      })
      .mockResolvedValueOnce({
        AuthenticationResult: { AccessToken: 'access-token' },
      })
      .mockResolvedValueOnce({ Username: 'person', UserAttributes: [] })

    const error = await signInWithCredentials(
      'person@example.test',
      'secret',
    ).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(MfaRequiredError)

    await expect(
      completeMfaSignIn((error as MfaRequiredError).challenge, '123456'),
    ).resolves.toMatchObject({
      accessToken: 'access-token',
      userId: 'library-user',
    })
    expect(send.mock.calls[1]?.[0].input).toEqual({
      ChallengeName: 'SOFTWARE_TOKEN_MFA',
      ClientId: 'client-id',
      Session: 'session',
      ChallengeResponses: {
        USERNAME: 'person',
        SOFTWARE_TOKEN_MFA_CODE: '123456',
      },
    })
  })
})
