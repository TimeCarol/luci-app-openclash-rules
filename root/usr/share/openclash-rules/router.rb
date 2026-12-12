# frozen_string_literal: true

require_relative 'deployment'

module OpenClashRules
  class Router
    NAME = 'openclash-rules'
    MODULE_PATH = "/etc/openclash/overwrite/#{NAME}"
    CONTROL = '/usr/lib/opkg/info/luci-app-openclash.control'

    def config(name)
      body = IO.popen(['ubus', 'call', 'uci', 'get', JSON.generate(config: name)], err: File::NULL, &:read)
      raise Invalid, '无法读取 UCI 配置' unless $?.success?

      JSON.parse(body).fetch('values')
    end

    def context
      raise Invalid, '未检测到受支持的 OpenClash 软件包' unless File.file?(CONTROL)

      oc = config('openclash')
      source = oc.fetch('config').fetch('config_path')
      unless source.match?(%r{\A/etc/openclash/config/[^/]+\.ya?ml\z}) && File.realpath(source) == source
        raise Invalid, '不支持此订阅路径'
      end
      slots = oc.values.select { |s| s['.type'] == 'config_overwrite' && s['name'] == NAME }
      entry = slots.first
      unless slots.size == 1 && entry['enable'] == '1' && entry['config'] == [source] &&
             entry['type'] == 'file'
        raise Invalid, '请为当前订阅单独启用 openclash-rules 本地覆写模块'
      end
      @runtime = "/etc/openclash/#{File.basename(source)}"
      unless oc['config']['enable'] == '1' && File.realpath(@runtime) == @runtime && alive?
        raise Invalid, '请先启动 OpenClash'
      end
      draft = config('openclash_rules').fetch('draft').fetch('data', '')
      raise Invalid, '需要已保存的有效草稿' unless draft.bytesize.between?(1, 32_768)

      { 'version' => File.read(CONTROL)[/^Version: (\S+)/, 1],
        'raw' => File.read(source), 'runtime' => File.read(@runtime),
        'source' => source, 'settings' => Digest::SHA256.file('/etc/config/openclash').hexdigest,
        'draft' => JSON.parse(draft) }
    end

    def alive?
      system('pidof', 'clash', out: File::NULL, err: File::NULL)
    end

    def restart(expected)
      return false unless system('/etc/init.d/openclash', 'restart', out: File::NULL, err: File::NULL)

      running = YAML.safe_load(File.read(@runtime), aliases: true)
      visible = Array(running['rules'])
      names = Array(running['proxy-groups']).map { |g| g['name'] }
      alive? && (expected['groups'] - names).empty? &&
        visible.first(expected['rules'].size) == expected['rules']
    end
  end
end
