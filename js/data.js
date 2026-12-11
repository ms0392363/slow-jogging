(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});

  SlowJog.DATA = {
    STORAGE_KEY: 'slowjog_wife_v1',

    SOUNDS: [
      {
        id: 'woodblock',
        name: '溫潤木魚',
        tag: '最推薦',
        desc: '圓潤不刺耳，邊追劇邊跑也聽得超清楚'
      },
      {
        id: 'bongo',
        name: '輕快手鼓',
        tag: '有律動',
        desc: '溫暖有彈性的打擊聲，腳步會跟著輕盈起來'
      },
      {
        id: 'tick',
        name: '俐落節拍器',
        tag: '精準派',
        desc: '清脆乾淨的機械聲，最適合穩定練習 180 步頻'
      },
      {
        id: 'shaker',
        name: '柔和沙鈴',
        tag: '超低干擾',
        desc: '像輕輕搖晃的沙沙伴奏，夜晚室內跑超舒服'
      },
      {
        id: 'droplet',
        name: '療癒水滴',
        tag: '放鬆系',
        desc: '清澈柔和的水滴感，暖身或緩和時特別療癒'
      }
    ],

    QUICK_BPMS: [168, 172, 180, 188],

    COUNTDOWN_PRESETS: [10, 15, 20, 30, 45],

    DEFAULT_PRESETS: [
      {
        id: 'preset_standard',
        name: '💖 標準微笑 180',
        bpm: 180,
        beatsPerGroup: 2,
        sound: 'woodblock',
        accentBeat1: true,
        isDefault: true
      },
      {
        id: 'preset_drama',
        name: '📺 輕鬆追劇跑',
        bpm: 170,
        beatsPerGroup: 4,
        sound: 'woodblock',
        accentBeat1: true,
        isDefault: true
      },
      {
        id: 'preset_warmup',
        name: '🌸 暖身舒活節奏',
        bpm: 150,
        beatsPerGroup: 4,
        sound: 'bongo',
        accentBeat1: true,
        isDefault: true
      },
      {
        id: 'preset_night',
        name: '🌙 夜間輕柔模式',
        bpm: 175,
        beatsPerGroup: 4,
        sound: 'shaker',
        accentBeat1: true,
        isDefault: true
      }
    ],

    SEGMENT_TEMPLATES: [
      {
        id: 'seg_beginner_20',
        name: '20 分鐘輕鬆入門',
        desc: '暖身 3 分 → 主跑 14 分 → 緩和 3 分',
        warmupMin: 3,
        warmupBpm: 150,
        mainMin: 14,
        mainBpm: 175,
        cooldownMin: 3,
        cooldownBpm: 130
      },
      {
        id: 'seg_classic_30',
        name: '30 分鐘經典微笑燃脂',
        desc: '暖身 3 分 → 主跑 24 分 → 緩和 3 分',
        warmupMin: 3,
        warmupBpm: 155,
        mainMin: 24,
        mainBpm: 180,
        cooldownMin: 3,
        cooldownBpm: 130
      },
      {
        id: 'seg_relax_15',
        name: '15 分鐘下班舒壓跑',
        desc: '暖身 2 分 → 主跑 11 分 → 緩和 2 分',
        warmupMin: 2,
        warmupBpm: 145,
        mainMin: 11,
        mainBpm: 170,
        cooldownMin: 2,
        cooldownBpm: 125
      }
    ],

    POSTURE_TIPS: [
      {
        badge: '01',
        title: '前腳掌先輕輕著地',
        desc: '像原地小碎步一樣，腳跟再順勢輕觸地面，膝蓋幾乎沒有衝擊力。'
      },
      {
        badge: '02',
        title: '膝蓋微彎像彈簧',
        desc: '全程保持一點點微彎彈性，身體微微前傾、重心輕鬆往前帶。'
      },
      {
        badge: '03',
        title: '不酸、不痛、不硬、不喘',
        desc: '如果覺得喘就放慢步幅或降一點 BPM，保持像散步一樣的輕鬆感。'
      },
      {
        badge: '04',
        title: '保持微笑，能順暢說話',
        desc: '這就是最棒的「微笑 Zone 2 燃脂速度」，搭配 Apple Watch 室內步行剛剛好！'
      }
    ],

    MOODS: [
      { id: 'happy', emoji: '🥰', label: '超開心' },
      { id: 'relaxed', emoji: '🌸', label: '很舒壓' },
      { id: 'energetic', emoji: '✨', label: '元氣滿滿' },
      { id: 'sweaty', emoji: '💦', label: '微微出汗' },
      { id: 'tired', emoji: '🧸', label: '有點累但做到了' }
    ],

    DEFAULT_QUOTES: {
      banners: [
        '寶貝老婆今天也只要輕鬆踏出第一步就好，不求快、只要舒服跑完就很棒 💖',
        '跑完記得打開按摩存摺！今天每一步都是在幫自己存專屬按摩券唷 ✨',
        '邊追劇邊超慢跑最棒了～保持微笑、呼吸順順的，我在旁邊幫妳加油 🌸',
        '不用跟別人比速度，寶貝老婆照自己的節奏跑，健康又漂亮 💕',
        'Apple Watch「室內步行」按下去，我們一起用最溫柔的步頻開始吧 ⌚💗'
      ],
      milestones: {
        5: '5 分鐘了！寶貝老婆的節奏超穩，身體慢慢熱起來囉 🌸',
        10: '已經 10 分鐘了耶～好厲害！肩膀放輕鬆、保持微笑繼續跑 💖',
        15: '15 分鐘達成！過一半囉，感覺微微出汗了對不對？超棒的 ✨',
        20: '哇！20 分鐘了！寶貝老婆超有毅力，跑完記得去兌換按摩券喔 💆‍♀️',
        25: '25 分鐘堅持住了！給超棒的寶貝老婆一個大大的抱抱 🤗💗',
        30: '30 分鐘大滿貫！今天的妳閃閃發亮，準備好收下老公的按摩服務了嗎 💕',
        45: '45 分鐘超級戰績！寶貝老婆太強啦，今晚雙腿按摩由我全包 👑'
      },
      completion: '辛苦了寶貝老婆！今天也穩穩完成超慢跑，妳真的超棒，記得去伸展一下再預約按摩喔 💖'
    },

    REPEATABLE_MASSAGE: {
      everyRuns: 5,
      title: '隨時召喚！老公專屬 15 分鐘部位任選按摩券',
      duration: '15 分鐘',
      area: '小腿／肩頸／背部／足底任選',
      desc: '每集滿 5 次超慢跑就自動入帳 1 張，隨時出示給老公就能立刻兌換！'
    },

    DEFAULT_MILESTONES: [
      {
        id: 'm_3',
        targetRuns: 3,
        title: '小腿舒緩按摩 10 分鐘',
        duration: '10 分鐘',
        desc: '跑完前幾次最需要放鬆小腿肌，由老公專人輕柔推開緊繃 💕',
        isCustom: false
      },
      {
        id: 'm_7',
        targetRuns: 7,
        title: '肩頸放鬆深層按摩 15 分鐘',
        duration: '15 分鐘',
        desc: '連續養成習慣的小禮物！幫寶貝老婆把肩頸壓力通通按散 🌸',
        isCustom: false
      },
      {
        id: 'm_14',
        targetRuns: 14,
        title: '雙腿＋足底完整舒壓 20 分鐘',
        duration: '20 分鐘',
        desc: '從腳底穴道一路按到大小腿，換回一雙輕飄飄的仙女腿 ✨',
        isCustom: false
      },
      {
        id: 'm_25',
        targetRuns: 25,
        title: '全身專屬頂級紓壓按摩 30 分鐘',
        duration: '30 分鐘',
        desc: '25 次里程碑達成！全套肩頸、腰背與雙腿頂級 VIP 按摩服侍 👑',
        isCustom: false
      }
    ],

    STRETCHES: [
      {
        id: 'calf_left',
        name: '左小腿牆邊舒展',
        side: '左腳在後',
        duration: 30,
        tip: '雙手輕扶牆壁或椅背，左腳往後踩穩、腳跟貼地，感受左小腿後方溫和拉長。',
        svg:
          '<svg viewBox="0 0 160 120" class="stretch-svg" aria-hidden="true">' +
          '<line x1="20" y1="104" x2="140" y2="104" stroke="#B5D6F4" stroke-width="4" stroke-linecap="round"/>' +
          '<line x1="122" y1="18" x2="122" y2="104" stroke="#8BC4F4" stroke-width="5" stroke-linecap="round"/>' +
          '<circle cx="88" cy="34" r="10" fill="#FFE0EA" stroke="#E8749A" stroke-width="3"/>' +
          '<path d="M86 44 L76 72 L96 76 L104 102" fill="none" stroke="#432E3B" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="M76 72 L46 102" fill="none" stroke="#E8749A" stroke-width="5" stroke-linecap="round"/>' +
          '<path d="M84 52 L118 48" fill="none" stroke="#432E3B" stroke-width="4" stroke-linecap="round"/>' +
          '<circle cx="46" cy="102" r="4" fill="#E8749A"/>' +
          '</svg>'
      },
      {
        id: 'calf_right',
        name: '右小腿牆邊舒展',
        side: '右腳在後',
        duration: 30,
        tip: '換右腳往後跨一步、腳跟輕踩地面不翹起，保持呼吸平穩，不要過度用力彈震。',
        svg:
          '<svg viewBox="0 0 160 120" class="stretch-svg" aria-hidden="true">' +
          '<line x1="20" y1="104" x2="140" y2="104" stroke="#B5D6F4" stroke-width="4" stroke-linecap="round"/>' +
          '<line x1="38" y1="18" x2="38" y2="104" stroke="#8BC4F4" stroke-width="5" stroke-linecap="round"/>' +
          '<circle cx="72" cy="34" r="10" fill="#FFE0EA" stroke="#E8749A" stroke-width="3"/>' +
          '<path d="M74 44 L84 72 L64 76 L56 102" fill="none" stroke="#432E3B" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="M84 72 L114 102" fill="none" stroke="#E8749A" stroke-width="5" stroke-linecap="round"/>' +
          '<path d="M76 52 L42 48" fill="none" stroke="#432E3B" stroke-width="4" stroke-linecap="round"/>' +
          '<circle cx="114" cy="102" r="4" fill="#E8749A"/>' +
          '</svg>'
      },
      {
        id: 'quad_left',
        name: '左大腿前側伸展',
        side: '左腳往後勾',
        duration: 30,
        tip: '右手輕扶牆或椅子保持平衡，左手輕握左腳背往臀部靠近，雙膝盡量併攏。',
        svg:
          '<svg viewBox="0 0 160 120" class="stretch-svg" aria-hidden="true">' +
          '<line x1="25" y1="104" x2="135" y2="104" stroke="#B5D6F4" stroke-width="4" stroke-linecap="round"/>' +
          '<circle cx="80" cy="28" r="10" fill="#FFE0EA" stroke="#E8749A" stroke-width="3"/>' +
          '<path d="M80 38 L80 68 L80 102" fill="none" stroke="#432E3B" stroke-width="4.5" stroke-linecap="round"/>' +
          '<path d="M80 68 L86 90 L102 74" fill="none" stroke="#E8749A" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="M80 46 L98 62 L102 74" fill="none" stroke="#432E3B" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="M80 46 L56 54" fill="none" stroke="#432E3B" stroke-width="4" stroke-linecap="round"/>' +
          '</svg>'
      },
      {
        id: 'quad_right',
        name: '右大腿前側伸展',
        side: '右腳往後勾',
        duration: 30,
        tip: '換手扶穩，右手輕抓右腳背往後上方伸展，骨盆維持端正不要向前凸腰喔。',
        svg:
          '<svg viewBox="0 0 160 120" class="stretch-svg" aria-hidden="true">' +
          '<line x1="25" y1="104" x2="135" y2="104" stroke="#B5D6F4" stroke-width="4" stroke-linecap="round"/>' +
          '<circle cx="80" cy="28" r="10" fill="#FFE0EA" stroke="#E8749A" stroke-width="3"/>' +
          '<path d="M80 38 L80 68 L80 102" fill="none" stroke="#432E3B" stroke-width="4.5" stroke-linecap="round"/>' +
          '<path d="M80 68 L74 90 L58 74" fill="none" stroke="#E8749A" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="M80 46 L62 62 L58 74" fill="none" stroke="#432E3B" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="M80 46 L104 54" fill="none" stroke="#432E3B" stroke-width="4" stroke-linecap="round"/>' +
          '</svg>'
      },
      {
        id: 'ankle_foot',
        name: '腳踝畫圈＋足底放鬆',
        side: '左右各 15 秒',
        duration: 30,
        tip: '腳尖點地輕輕順時針、逆時針畫圈轉動腳踝，幫剛剛辛苦墊腳步的小腳掌鬆一下。',
        svg:
          '<svg viewBox="0 0 160 120" class="stretch-svg" aria-hidden="true">' +
          '<line x1="25" y1="104" x2="135" y2="104" stroke="#B5D6F4" stroke-width="4" stroke-linecap="round"/>' +
          '<path d="M68 24 L68 78 L88 100" fill="none" stroke="#432E3B" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<circle cx="94" cy="96" r="16" fill="none" stroke="#66ACE8" stroke-width="3" stroke-dasharray="5 5"/>' +
          '<path d="M107 88 L112 96 L103 98" fill="none" stroke="#66ACE8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<circle cx="90" cy="100" r="4" fill="#E8749A"/>' +
          '</svg>'
      },
      {
        id: 'shoulder_breath',
        name: '肩頸開胸深呼吸',
        side: '吸氣 4 秒・吐氣 6 秒',
        duration: 30,
        tip: '雙手在背後輕輕交握往後延伸開胸，鼻子深深吸氣、嘴巴慢慢吐氣，收下今天的成就感！',
        svg:
          '<svg viewBox="0 0 160 120" class="stretch-svg" aria-hidden="true">' +
          '<circle cx="80" cy="30" r="11" fill="#FFE0EA" stroke="#E8749A" stroke-width="3"/>' +
          '<path d="M80 41 L80 80" fill="none" stroke="#432E3B" stroke-width="5" stroke-linecap="round"/>' +
          '<path d="M80 48 C60 54 52 72 64 82" fill="none" stroke="#E8749A" stroke-width="4" stroke-linecap="round"/>' +
          '<path d="M80 48 C100 54 108 72 96 82" fill="none" stroke="#E8749A" stroke-width="4" stroke-linecap="round"/>' +
          '<path d="M56 32 Q42 22 50 12 M104 32 Q118 22 110 12" fill="none" stroke="#8BC4F4" stroke-width="3" stroke-linecap="round"/>' +
          '<path d="M72 80 L68 106 M88 80 L92 106" fill="none" stroke="#432E3B" stroke-width="4.5" stroke-linecap="round"/>' +
          '</svg>'
      }
    ],

    RUNNER_STYLES: [
      { id: 'real', label: '原版', icon: '📷' },
      { id: 'ghibli', label: '吉卜力', icon: '🌿' }
    ],

    RUNNER_PHOTOS: [
      {
        id: 'p01',
        name: '照片 1',
        real: {
          left: './assets/runners/real/p01_left.png?v=20261210',
          right: './assets/runners/real/p01_right.png?v=20261210',
          thumb: './assets/runners/thumbs/p01_real.png?v=20261210'
        },
        ghibli: {
          left: './assets/runners/ghibli/p01_left.png?v=20261208b',
          right: './assets/runners/ghibli/p01_right.png?v=20261208b',
          thumb: './assets/runners/thumbs/p01_ghibli.png?v=20261208b'
        }
      },
      {
        id: 'p02',
        name: '照片 2',
        real: {
          left: './assets/runners/real/p02_left.png?v=20261210',
          right: './assets/runners/real/p02_right.png?v=20261210',
          thumb: './assets/runners/thumbs/p02_real.png?v=20261210'
        },
        ghibli: {
          left: './assets/runners/ghibli/p02_left.png?v=20261210c',
          right: './assets/runners/ghibli/p02_right.png?v=20261208b',
          thumb: './assets/runners/thumbs/p02_ghibli.png?v=20261208b'
        }
      },
      {
        id: 'p04',
        name: '照片 3',
        real: {
          left: './assets/runners/real/p04_left.png?v=20261210',
          right: './assets/runners/real/p04_right.png?v=20261210',
          thumb: './assets/runners/thumbs/p04_real.png?v=20261210'
        },
        ghibli: {
          left: './assets/runners/ghibli/p04_left.png?v=20261210c',
          right: './assets/runners/ghibli/p04_right.png?v=20261208b',
          thumb: './assets/runners/thumbs/p04_ghibli.png?v=20261208b'
        }
      },
      {
        id: 'p05',
        name: '照片 4',
        real: {
          left: './assets/runners/real/p05_left.png?v=20261210',
          right: './assets/runners/real/p05_right.png?v=20261210',
          thumb: './assets/runners/thumbs/p05_real.png?v=20261210'
        },
        ghibli: {
          left: './assets/runners/ghibli/p05_left.png?v=20261208b',
          right: './assets/runners/ghibli/p05_right.png?v=20261208b',
          thumb: './assets/runners/thumbs/p05_ghibli.png?v=20261208b'
        }
      }
    ],

    DEFAULT_STATE: {
      version: 2,
      updatedAt: '',
      settingsUpdatedAt: '',
      metronomeUpdatedAt: '',
      presetsUpdatedAt: '',
      settings: {
        nickname: '寶貝老婆',
        weeklyGoalRuns: 4,
        weightKg: 52,
        age: 28,
        watchSyncEnabled: true,
        wakeLockEnabled: true,
        showQuotes: true,
        visualCueMode: 'foot', // 'foot' | 'breath' | 'none'
        runnerPhotoIndex: 0,
        runnerStyle: 'real', // 'real' | 'ghibli'
        customBannerQuotes: [],
        customCompletionQuote: '',
        cloudSync: {
          workerUrl: '',
          token: '',
          autoSync: true,
          lastSyncAt: ''
        }
      },
      metronome: {
        bpm: 180,
        beatsPerGroup: 2,
        sound: 'woodblock',
        accentBeat1: true,
        volume: 0.85,
        mode: 'free', // 'free' | 'countdown' | 'segment'
        countdownMinutes: 20,
        segmentConfig: {
          templateId: 'seg_classic_30',
          warmupMin: 3,
          warmupBpm: 155,
          mainMin: 24,
          mainBpm: 180,
          cooldownMin: 3,
          cooldownBpm: 130
        }
      },
      presets: [],
      records: [],
      customRewards: [],
      redeemedRewards: [],
      deletedIds: {
        records: {},
        customRewards: {},
        redeemedRewards: {}
      }
    }
  };
})(window);
