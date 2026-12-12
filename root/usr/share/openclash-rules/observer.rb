# frozen_string_literal: true

require 'json'
require_relative 'preview'

module OpenClashRules
  class Observer
    LIMIT = 2 * 1024 * 1024
    ERRORS = { 401 => 'denied', 403 => 'denied', 404 => 'unsupported', 408 => 'timeout' }.freeze

    def initialize(runtime)
      @runtime = runtime
    end

    def observe(query, groups)
      host = OpenClashRules.domain(query, '查询')
      loaded = nil
      code, body = request('/rules')
      return { state: ERRORS.fetch(code, 'offline') } unless code == 200

      rules = JSON.parse(body).fetch('rules')
      return { state: 'unsupported' } unless rules.is_a?(Array)

      loaded = rules.size
      code, body = request('/connections')
      return { loaded: loaded, state: ERRORS.fetch(code, 'offline') } unless code == 200

      entries = JSON.parse(body).fetch('connections')
      entries = [] if entries.nil?
      raise TypeError unless entries.is_a?(Array)

      allowed = BUILTINS + groups
      targets = entries.filter_map do |entry|
        name = entry.fetch('metadata').fetch('host')
        next unless name.to_s.downcase.delete_suffix('.') == host

        chain = entry.fetch('chains')
        raise TypeError unless chain.is_a?(Array)

        chain.reverse.find { |n| allowed.include?(n) } || '其他出口'
      end.uniq
      { loaded: loaded, state: targets.empty? ? 'empty' : 'observed', targets: targets }
    rescue JSON::ParserError, KeyError, NoMethodError, TypeError
      { state: 'unsupported', loaded: loaded }
    rescue SystemCallError, IOError
      { state: 'offline', loaded: loaded }
    end

    private

    def request(path)
      port = @runtime.fetch('external-controller').split(':').last
      key = @runtime.fetch('secret').to_s
      return [401, nil] unless port.match?(/\A\d{1,5}\z/) && port.to_i.between?(1, 65_535) &&
                               !key.empty? && !key.match?(/[[:cntrl:]]/)

      cmd = ['curl', '--disable', '-sS', '--noproxy', '*', '--max-time', '2',
             '--max-filesize', LIMIT.to_s, '-H', '@-', '-w', '%{http_code}',
             "http://127.0.0.1:#{port}/#{path.delete_prefix('/')}"]
      response = IO.popen(cmd, 'r+', err: File::NULL) do |io|
        io.puts("Authorization: Bearer #{key}")
        io.close_write
        io.read(LIMIT + 4)
      end
      return [408, nil] if $?.exitstatus == 28
      return [0, nil] unless $?.success? && response && response.bytesize.between?(3, LIMIT + 3)

      [response.byteslice(-3, 3).to_i, response.byteslice(0, response.bytesize - 3)]
    end
  end
end
