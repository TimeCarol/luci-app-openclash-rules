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

    def source_path(oc)
      source = oc.fetch('config').fetch('config_path')
      unless source.match?(%r{\A/etc/openclash/config/[^/]+\.ya?ml\z}) && File.realpath(source) == source
        raise Invalid, '不支持此订阅路径'
      end
      source
    end

    def candidates
      source = source_path(config('openclash'))
      Deployment.candidates(YAML.safe_load(File.read(source), aliases: true))
    end

    def installed_version(control = CONTROL, apk = '/usr/bin/apk')
      name = 'luci-app-openclash'
      version = '0.48.002'
      if File.file?(control)
        header = File.read(control)
        return version if header.scan(/^Package: (\S+)$/) == [[name]] &&
                          header.scan(/^Version: (\S+)$/) == [[version]]
      elsif File.executable?(apk)
        command = [apk, 'query', '--no-network', '--installed', '--fields', 'name,version',
                   '--format', 'json', name]
        body = IO.popen(command, err: File::NULL) { |io| io.read(4097) }
        if $?.success? && body && body.bytesize <= 4096 &&
           JSON.parse(body) == [{ 'name' => name, 'version' => version }]
          return version
        end
      end
      raise Invalid, '仅支持已安装的 OpenClash 0.48.002'
    rescue SystemCallError, JSON::ParserError
      raise Invalid, '无法核对 OpenClash 软件包'
    end

    def context
      version = installed_version
      oc = config('openclash')
      source = source_path(oc)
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

      { 'version' => version,
        'raw' => File.read(source), 'runtime' => File.read(@runtime),
        'source' => source, 'settings' => Digest::SHA256.file('/etc/config/openclash').hexdigest,
        'draft' => JSON.parse(draft) }
    end

    def alive?
      system('pidof', 'clash', out: File::NULL, err: File::NULL)
    end

    def download(item)
      raise Invalid, '来源未登记' unless Sync::SOURCES[item['id']] == item

      url = item.fetch('url')
      unless url.start_with?('https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/',
                             'https://raw.githubusercontent.com/v2fly/domain-list-community/') ||
             url == 'https://openai.com/chatgpt-voice.json'
        raise Invalid, '来源地址不受支持'
      end
      command = ['curl', '--disable', '-fsS', '--proto', '=https', '--max-redirs', '0',
                 '--max-filesize', Catalog::LIMIT.to_s, '--connect-timeout', '5',
                 '--max-time', '20', '-w', '%{http_code}', '--url', url]
      response = IO.popen(command, err: File::NULL) { |io| io.read(Catalog::LIMIT + 4) }
      unless $?.success? && response && response.bytesize <= Catalog::LIMIT + 3 && response.end_with?('200')
        raise Invalid, '下载失败、发生重定向或超出限制'
      end

      response.byteslice(0, response.bytesize - 3).force_encoding('UTF-8')
    end

    def refresh(name)
      port = Integer(@running.fetch('external-controller').split(':').last)
      controller_key = @running.fetch('secret').to_s
      return false unless port.between?(1, 65_535) && !controller_key.empty? &&
                          !controller_key.match?(/[[:cntrl:]]/)

      cmd = ['curl', '--disable', '-sS', '--noproxy', '*', '--max-time', '8', '-X', 'PUT',
             '-H', '@-', '-o', '/dev/null', '-w', '%{http_code}',
             "http://127.0.0.1:#{port}/providers/rules/#{name}"]
      code = IO.popen(cmd, 'r+', err: File::NULL) do |io|
        io.puts("Authorization: Bearer #{controller_key}")
        io.close_write
        io.read
      end
      $?.success? && %w[200 204].include?(code)
    end

    def synchronize
      ctx = context
      raise Invalid, '不支持当前 OpenClash 版本' unless ctx['version'] == '0.48.002'

      @running = YAML.safe_load(ctx.fetch('runtime'), aliases: true)
      bindings = Sync.bindings(ctx.fetch('draft'))
      active = bindings.filter_map do |b|
        id = b['id']
        name = "ocr-#{id}"
        provider = @running.fetch('rule-providers', {})[name]
        next unless provider
        unless provider['type'] == 'file' && provider['path'] == Sync.definition(id)['path']
          raise Invalid, '运行中的同名来源冲突'
        end
        id
      end
      report = Sync.new(Sync::DIR, self).run(bindings, active)
      bindings.count { |b| report[b['id']]['state'] == 'error' }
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
