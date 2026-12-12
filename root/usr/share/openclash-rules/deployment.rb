# frozen_string_literal: true

require 'json'
require 'digest/sha2'
require_relative 'preview'
require_relative 'sync'

module OpenClashRules
  class Deployment
    HEADER = "# openclash-rules:v1\n"
    EMPTY = { 'groups' => [], 'rules' => [] }.freeze

    def initialize(adapter, path)
      @adapter = adapter
      @path = path
    end

    def self.compile(draft)
      raise Invalid, '请先保存草稿' unless draft.is_a?(Hash) && draft['version'] == 1 &&
        draft['groups'].is_a?(Array) && draft['rules'].is_a?(Array)

      groups = draft['groups']
      unless groups.all? { |g| g.is_a?(String) && !g.include?('$') && !%w[GLOBAL PASS COMPATIBLE REJECT-DROP].include?(g) }
        raise Invalid, '分组包含保留名称或变量'
      end
      entries = draft['rules'].map do |r|
        unless r.is_a?(Hash) && [true, false].include?(r['enabled']) &&
            %w[type domain target].all? { |k| r[k].is_a?(String) }
          raise Invalid, '规则格式无效'
        end
        r.reject { |k, _| k == 'enabled' }
      end
      data = { 'version' => 1, 'groups' => groups, 'rules' => entries }
      rules = OpenClashRules.parse(YAML.dump(data))
      active = rules.each_with_index.filter_map { |r, i| r.to_s if draft['rules'][i]['enabled'] }
      Sync.bindings(draft).each do |binding|
        active << "RULE-SET,ocr-#{binding['id']},#{binding['target']}"
      end
      { 'groups' => groups, 'rules' => active }
    end

    def self.render(policy)
      return HEADER if policy == EMPTY

      groups = policy['groups'].map { |name| { 'name' => name, 'type' => 'select', 'include-all' => true } }
      lines = [HEADER.chomp, '[YAML]']
      providers = {}
      policy['rules'].grep(/\ARULE-SET,/).each do |rule|
        name = rule.split(',')[1]
        providers[name] = Sync.definition(name.delete_prefix('ocr-'))
      end
      lines << "rule-providers: #{JSON.generate(providers)}" unless providers.empty?
      lines << "+proxy-groups: #{JSON.generate(groups)}" unless groups.empty?
      lines << "+rules: #{JSON.generate(policy['rules'])}" unless policy['rules'].empty?
      lines.join("\n") + "\n"
    end

    def self.previous(content)
      return EMPTY if content == HEADER
      raise Invalid, '覆写路径已被其他文件占用' unless content.start_with?(HEADER + "[YAML]\n")

      values = YAML.safe_load(content.lines.drop(2).join)
      prior = { 'groups' => values.fetch('+proxy-groups', []).map { |g| g.fetch('name') },
                'rules' => values.fetch('+rules', []) }
      raise Invalid, '检测到手动编辑的覆写模块' unless render(prior) == content

      prior
    rescue Psych::Exception, KeyError, TypeError, NoMethodError
      raise Invalid, '原覆写模块格式无效'
    end

    def self.names(data)
      %w[proxies proxy-groups].flat_map { |k| Array(data[k]).map { |n| n.fetch('name') } }
    end

    def plan
      context = @adapter.context
      raise Invalid, '当前仅支持 OpenClash 0.48.002' unless context['version'] == '0.48.002'
      unless File.file?(@path) && !File.symlink?(@path) && File.realpath(@path) == @path
        raise Invalid, '请检查专用模块路径'
      end

      content = File.binread(@path, MAX_BYTES + 1)&.force_encoding('UTF-8')
      raise Invalid, '专用模块为空或过大' unless content && content.bytesize <= MAX_BYTES

      prior = self.class.previous(content)
      proposed = self.class.compile(context['draft'])
      raw, running = %w[raw runtime].map { |key| YAML.safe_load(context.fetch(key), aliases: true) }
      cache = Sync.bindings(context['draft']).map do |binding|
        id = binding['id']
        name = "ocr-#{id}"
        existing = running.fetch('rule-providers', {})[name]
        if raw.fetch('rule-providers', {}).key?(name) || (existing &&
            (!prior['rules'].any? { |r| r.start_with?("RULE-SET,#{name},") } ||
             existing['path'] != Sync.definition(id)['path']))
          raise Invalid, '规则提供者名称冲突'
        end
        bytes = Sync.owned(Sync.cache_path(Sync::DIR, id))
        raise Invalid, '请先同步已选在线来源' unless bytes

        Digest::SHA256.hexdigest(bytes)
      end
      occupied = self.class.names(raw) | (self.class.names(running) - prior['groups'])
      raise Invalid, '分组名与已有代理或分组冲突' unless (proposed['groups'] & occupied).empty?
      if !proposed['groups'].empty? && Array(raw['proxies']).empty? && !raw['proxy-providers']&.any?
        raise Invalid, '订阅没有可用节点来源'
      end

      generated = self.class.render(proposed)
      raise Invalid, '生成结果不一致' unless self.class.previous(generated) == proposed

      digest = Digest::SHA256.hexdigest(JSON.generate([context, content, generated, cache]))
      { before: prior, after: proposed, changed: content != generated, fingerprint: digest }
    rescue Psych::Exception, KeyError, TypeError, NoMethodError
      raise Invalid, '订阅或当前运行配置格式不受支持'
    end

    def stage(name, content)
      File.open(name, File::WRONLY | File::CREAT | File::EXCL, 0o600) do |file|
        file.write(content)
        file.fsync
      end
    end

    def apply(fingerprint)
      File.open(File.dirname(@path), 'r') do |lock|
        raise Invalid, '其他应用任务正在执行' unless lock.flock(File::LOCK_EX | File::LOCK_NB)

        result = plan
        raise Invalid, '配置已变化，请重新预览' unless result[:fingerprint] == fingerprint
        return result unless result[:changed]

        replace(result)
        result
      end
    end

    private

    def replace(result)
      backup = "#{@path}.rollback"
      pending = "#{@path}.new"
      raise Invalid, '存在未完成事务，请检查恢复文件' if [pending, backup].any? { |p| File.exist?(p) || File.symlink?(p) }

      # Both files are on the target filesystem before the first rename.
      begin
        stage(backup, File.read(@path))
        stage(pending, self.class.render(result[:after]))
        raise Invalid, '应用前配置已变化' unless plan[:fingerprint] == result[:fingerprint]

        File.rename(pending, @path)
      rescue StandardError
        [pending, backup].each { |p| File.unlink(p) if File.file?(p) }
        raise
      end
      begin
        raise Invalid, '重载未通过验证' unless @adapter.restart(result[:after])
      rescue StandardError
        File.rename(backup, @path)
        recovered = @adapter.restart(result[:before]) rescue false
        raise Invalid, recovered ? '应用失败，已恢复旧模块并重新启动' : '旧模块已恢复，服务状态需人工检查'
      end
      File.unlink(backup)
    end
  end
end
