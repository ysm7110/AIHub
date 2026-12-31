// [phoneLink] Every line of the entrance that a person can read (phone page or the PC's settings).
import type { PhoneError } from '../../shared/phoneApi'

export const T = {
  // phone
  refused: '이 주소에서는 열 수 없어요.',
  notFound: '없는 주소예요.',
  badRequest: '요청을 읽지 못했어요. 화면을 새로 고친 뒤 다시 해 주세요.',
  tooBig: '글이 너무 길어요.',
  fileBig: '파일이 너무 커요.',
  fileMany: '파일을 너무 많이 올렸어요. 몇 분 뒤 다시 해 주세요.',
  fileBusy: '다른 파일을 받는 중이에요. 잠시 뒤 다시 해 주세요.',
  busy: '요청이 너무 많아요. 잠시 뒤 다시 해 주세요.',
  tooMany: '너무 여러 번 시도했어요. 몇 분 뒤 다시 해 주세요.',
  login: '다시 로그인해 주세요.',
  fresh: '본인 확인을 다시 해 주세요.',
  code: '번호가 맞지 않거나 시간이 지났어요. PC 에서 새 번호를 만들어 주세요.',
  confirm: '본인 확인을 마치지 못했어요. 처음부터 다시 해 주세요.',
  noDevice: '등록한 기기가 없어요. PC 에서 등록 번호를 만들어 주세요.',
  gone: '방을 찾지 못했어요.',
  failed: 'PC 에서 처리하지 못했어요. PC 의 AI Hub 를 확인해 주세요.',
  slow: '아직 처리 중이에요. 방을 다시 열어 확인해 주세요.',
  onceFull: '이 로그인으로 너무 많은 일을 했어요. 로그아웃한 뒤 다시 들어와 주세요.',
  preparing: 'PC 와 연결을 준비하는 중이에요. 조금만 기다려 주세요.',
  closing: 'PC 에서 연결을 닫고 있어요.',
  onceOther: '같은 번호로 다른 요청이 왔어요. 다시 해 주세요.',
  switched: '그 사이 PC 에서 설정이 바뀌어 하지 않았어요. 방을 확인한 뒤 다시 해 주세요.',
  // PC
  noName: '이름 없는 기기',
  noTailscale: 'Tailscale 을 찾지 못했어요. PC 에 설치하고 로그인한 뒤 다시 해 주세요.',
  noAnswer: 'Tailscale 이 응답하지 않아요. Tailscale 이 켜져 있는지 확인해 주세요.',
  needLogin: 'Tailscale 에 로그인되어 있지 않아요. 로그인한 뒤 다시 해 주세요.',
  notRunning: 'Tailscale 연결이 꺼져 있어요. 켠 뒤 다시 해 주세요.',
  tagged: '이 PC 는 Tailscale 에 개인 계정으로 연결되어 있지 않아 쓸 수 없어요.',
  noDns: 'Tailscale 관리 화면에서 MagicDNS 를 켜 주세요.',
  noCert: 'Tailscale 관리 화면에서 HTTPS 인증서를 켜 주세요.',
  unread: 'Tailscale 의 상태를 알아볼 수 없어서 연결하지 않았어요.',
  taken: 'Tailscale 의 같은 자리(443)를 다른 연결이 이미 쓰고 있어요. 덮어쓰지 않고 멈췄어요.',
  beside: '이 PC 의 Tailscale 주소를 다른 HTTPS 연결도 쓰고 있어요. 로그인 정보가 그쪽에도 갈 수 있어서 연결하지 않았어요. 그 연결을 먼저 꺼 주세요.',
  serveFailed: 'Tailscale 에 연결하지 못했어요. 잠시 뒤 다시 해 주세요.',
  lost: 'Tailscale 연결이 끊겼어요. 잠시 뒤 다시 연결해 볼게요.',
  stillThere: 'Tailscale 에서 연결이 사라진 것을 아직 확인하지 못했어요. 그동안 들어오는 요청은 모두 막고 있어요. 계속 이러면 Tailscale 을 껐다 켜 주세요.',
  changed: 'Tailscale 주소나 계정이 바뀌었어요. 다시 연결해 주세요.',
  portTaken: (port: number): string => `입구 번호 ${port} 를 다른 프로그램이 쓰고 있어서 열지 못했어요.`,
  portFailed: (port: number): string => `입구 번호 ${port} 를 열지 못했어요.`,
  testOnly: '시험용 앱에서는 입구를 열지 않아요. (AIHUB_PHONE_PORT 를 줄 때만 열려요)',
  noPage: '폰 화면 파일이 없어서 열지 못했어요. 앱을 다시 설치해 주세요.',
  broken: (file: string): string => `등록한 기기 파일을 읽지 못해 아무도 들이지 않고 있어요. 파일은 그대로 두었어요: ${file}`,
  saveFailed: '저장하지 못했어요. 디스크에 빈 자리가 있는지 확인해 주세요.',
  kickNotSaved: '기기를 끊은 것을 저장하지 못했어요. 그래서 폰 연결을 모두 닫았어요. 다시 [끊기]를 눌러 주세요.',
  offNotSaved: '연결은 닫았지만 끈 것을 저장하지 못했어요. 다시 [끄기]를 눌러 주세요.',
  blocked: '지난번에 끊거나 끈 것이 저장되지 않아 모든 기기를 막아 두었어요. 끊으려던 기기를 다시 끊어 주세요.',
  blockedAll: '지난번에 끊거나 끈 것이 저장되지 않았고 어느 기기였는지 알 수 없어서 모두 막아 두었어요. 아래 기기를 모두 [끊기] 하면 풀려요. 그 뒤 다시 등록해 주세요.',
  unaskedNotSaved: '스위치는 지금 껐지만 저장하지 못했어요. 앱을 다시 켜도 꺼진 채로 시작하고, 그때 폰 연결은 직접 다시 해야 할 수 있어요.',
  finished: '지난번에 저장하지 못한 끊기·끄기를 마저 끝냈어요. 쓰려면 다시 연결해 주세요.',
  notInBuild: '이 설치본에는 없는 기능이에요.',
  quitting: '앱을 끄는 중이에요.',
  opening: '연결하는 중이에요. 잠시만 기다려 주세요.',
  notOpen: '먼저 연결해 주세요.',
  canceled: '연결을 그만뒀어요.',
  tooManyDevices: '기기를 더 등록할 수 없어요. 안 쓰는 기기를 끊어 주세요.',
  noSuchDevice: '이미 끊은 기기예요.',
  badInput: '요청이 올바르지 않아요.'
}

/** A refusal with its HTTP status. The message is ready to show. */
export class Refuse extends Error {
  readonly status: number
  readonly error: PhoneError['error']
  constructor(status: number, error: PhoneError['error'], message: string) {
    super(message)
    this.status = status
    this.error = error
  }
}
