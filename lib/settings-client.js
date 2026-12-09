window.__ModuleLoader__.load({
  id: 'dsh-whale-widget',
  factory(require) {
    const React = require('react')
    function WhaleSettings() {
      const root = React.useRef(null)
      React.useEffect(() => {
        let active = true
        let dispose
        const container = root.current
        import('/dsh-whale/social-settings.js')
          .then(module => { if (active) dispose = module.mountSettings(container) })
          .catch(() => { if (active) container.textContent = '小鲸鱼设置加载失败，请重新打开。' })
        return () => { active = false; dispose?.() }
      }, [])
      return React.createElement('div', { ref: root })
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.get?.('slots') || ctx.slots
        if (!slots) return
        slots.inject('settings.section', () => slots.register({
          name: 'settings.section', id: 'dsh-whale-widget-settings', label: '小鲸鱼设置', order: 48,
        }, () => React.createElement(WhaleSettings)))
      },
    }
  },
})
