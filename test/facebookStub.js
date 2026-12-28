import axios from 'axios';
import sinon from 'sinon';

const DEBUG_URL = 'https://graph.facebook.com/debug_token';

/** Stubs axios.get. Facebook says every token is valid and made for this app (spec 023). */
export function stubFacebook() {
  const stub = sinon.stub(axios, 'get');
  stub.withArgs(DEBUG_URL).callsFake(async () => ({
    data: { data: { is_valid: true, app_id: process.env.FACEBOOK_APP_ID } },
  }));
  return stub;
}

/** Calls that read the rider's Facebook profile. */
export const profileCalls = (stub) =>
  stub
    .getCalls()
    .filter((call) => call.args[0].startsWith('https://graph.facebook.com/me'));
